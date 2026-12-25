/**
 * 物品清单与个人物品库（一级 tab）
 * ============================================================================
 * 页面上半部分保留「常备物品」（家庭常备 / 我的常备，由 `ChecklistPanel` 承载），
 * 下半部分提供「我的物品库」（PRIVATE 域个人物品，仅自己/代管成员可见）：
 *   · 物品卡片展示缩略图，点击可调 `Taro.previewImage` 全屏大图预览；
 *   · 新增 / 编辑物品表单支持拍照或从相册选图上传（复用 `utils/upload.ts`）与清除图片；
 *   · 支持按分类筛选、只看本人 / 含代管家人切换与删除二次确认。
 */

import { useCallback, useMemo, useState } from 'react';
import { Image, Input, ScrollView, Text, Textarea, View } from '@tarojs/components';
import Taro from '@tarojs/taro';

import { api } from '../api';
import { ensureFamily } from '../api/family';
import type { Item } from '../api/types';
import { ChecklistPanel } from '../components/ChecklistPanel';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, Loading } from '../components/Loading';
import { PageLayout } from '../components/PageLayout';
import { SectionTitle } from '../components/shared';
import { useAsync } from '../hooks/useAsync';
import { useShareCard } from '../hooks/useShareCard';
import { ITEM_CATEGORIES } from '../utils/constants';
import { previewPhotos } from '../utils/preview';
import { pickAndUploadItemPhoto } from '../utils/upload';

/** 解析物品可渲染图片地址（优先取本会话本地临时路径，确保上传后即时回显） */
function resolveItemPhotoSrc(item: Item, localPhotos: Record<string, string>): string {
  const local = localPhotos[item.id];
  if (local !== undefined && local !== '') return local;
  return typeof item.photoUrl === 'string' ? item.photoUrl : '';
}

export function ItemsPage() {
  // 顶层注册页面级转发（早退分支之前）—— 否则微信里右上角转发菜单是灰的
  useShareCard();

  const q = useAsync(
    useCallback(() => api.listFamilies(), []),
    [],
  );

  const familyId = (q.data ?? [])[0]?.id ?? '';

  // 家庭还没读到就先别渲染清单 —— 否则 ChecklistPanel 会拿空 familyId 发一次
  // 注定失败的请求（共享清单按家庭过滤，空 familyId 什么都拿不到）
  if (q.loading) {
    return (
      <PageLayout title="物品清单" sub="常备物品：家庭一半，我的一半">
        <Loading text="读取家庭…" />
      </PageLayout>
    );
  }

  return (
    <PageLayout title="物品清单" sub="常备物品：家庭一半，我的一半">
      <ErrorBoundary
        fallback={(retry) => <ErrorBox message="物品清单加载遇到异常，请重试" onRetry={retry} />}
      >
        <ChecklistPanel familyId={familyId} />
      </ErrorBoundary>

      <ErrorBoundary
        fallback={(retry) => <ErrorBox message="个人物品库加载遇到异常，请重试" onRetry={retry} />}
      >
        <PersonalItemsSection familyId={familyId} onFamilyResolved={() => q.reload()} />
      </ErrorBoundary>
    </PageLayout>
  );
}

/** 个人物品库分区：物品卡片缩略图展示、大图预览、新增/编辑拍照选图与清除 */
function PersonalItemsSection({
  familyId,
  onFamilyResolved,
}: {
  familyId: string;
  onFamilyResolved: () => void;
}) {
  const [mineOnly, setMineOnly] = useState(true);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [localPhotos, setLocalPhotos] = useState<Record<string, string>>({});

  // 弹层表单状态
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [note, setNote] = useState('');
  /** undefined = 无图；string = 已上传的 URL；null = 编辑时用户清除了原图 */
  const [draftPhotoUrl, setDraftPhotoUrl] = useState<string | null | undefined>(undefined);
  const [draftLocalPath, setDraftLocalPath] = useState('');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState('');

  const itemsQ = useAsync(
    useCallback(() => api.listItems({ mineOnly }), [mineOnly]),
    [mineOnly],
  );

  Taro.useDidShow(() => {
    itemsQ.reload();
  });

  const items = itemsQ.data ?? [];

  const visibleItems = useMemo(() => {
    if (selectedCategory === '') return items;
    return items.filter((it) => it.category === selectedCategory);
  }, [items, selectedCategory]);

  /** 所有带图物品的可预览地址集合（大图预览支持左右滑动） */
  const previewUrls = useMemo(
    () =>
      visibleItems.map((it) => resolveItemPhotoSrc(it, localPhotos)).filter((src) => src !== ''),
    [visibleItems, localPhotos],
  );

  const openCreate = (): void => {
    setEditing(null);
    setName('');
    setCategory(selectedCategory);
    setQuantity('1');
    setNote('');
    setDraftPhotoUrl(undefined);
    setDraftLocalPath('');
    setFormErr('');
    setSheetOpen(true);
  };

  const openEdit = (item: Item): void => {
    setEditing(item);
    setName(item.name);
    setCategory(item.category ?? '');
    setQuantity(String(item.quantity));
    setNote(item.note ?? '');
    const existingUrl =
      typeof item.photoUrl === 'string' && item.photoUrl !== '' ? item.photoUrl : undefined;
    setDraftPhotoUrl(existingUrl);
    setDraftLocalPath(localPhotos[item.id] ?? '');
    setFormErr('');
    setSheetOpen(true);
  };

  const handlePickPhoto = async (): Promise<void> => {
    if (uploadingPhoto || saving) return;
    setUploadingPhoto(true);
    setFormErr('');
    try {
      const uploaded = await pickAndUploadItemPhoto();
      if (uploaded === null) return;
      setDraftPhotoUrl(uploaded.photoUrl);
      setDraftLocalPath(uploaded.localPath);
    } catch (e: unknown) {
      setFormErr(e instanceof Error ? e.message : '照片没传上去，请再试一次');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleClearPhoto = (): void => {
    if (uploadingPhoto || saving) return;
    setDraftPhotoUrl(editing !== null ? null : undefined);
    setDraftLocalPath('');
  };

  const stepQuantity = (delta: number): void => {
    const parsed = Number.parseInt(quantity, 10);
    const base = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
    const next = Math.max(1, Math.min(9999, base + delta));
    setQuantity(String(next));
  };

  const handleSave = async (): Promise<void> => {
    const cleanName = name.trim();
    if (cleanName === '') {
      setFormErr('请先写上物品名字，比如：防晒薄外套');
      return;
    }
    const parsedQty = Number.parseInt(quantity.trim(), 10);
    if (!Number.isFinite(parsedQty) || parsedQty < 1 || parsedQty > 9999) {
      setFormErr('数量请填 1 到 9999 之间的整数');
      return;
    }
    if (saving || uploadingPhoto) return;

    setSaving(true);
    setFormErr('');
    const cleanNote = note.trim();

    try {
      let saved: Item;
      if (editing === null) {
        let targetFamilyId = familyId;
        if (targetFamilyId === '') {
          targetFamilyId = (await ensureFamily(api)).id;
          onFamilyResolved();
        }
        saved = await api.createItem({
          familyId: targetFamilyId,
          name: cleanName,
          ...(category !== '' ? { category } : {}),
          quantity: parsedQty,
          ...(cleanNote !== '' ? { note: cleanNote } : {}),
          ...(typeof draftPhotoUrl === 'string' && draftPhotoUrl !== ''
            ? { photoUrl: draftPhotoUrl }
            : {}),
        });
      } else {
        const hadPhoto = typeof editing.photoUrl === 'string' && editing.photoUrl !== '';
        const photoPatch =
          draftPhotoUrl === null
            ? hadPhoto
              ? { photoUrl: null }
              : {}
            : typeof draftPhotoUrl === 'string' && draftPhotoUrl !== ''
              ? { photoUrl: draftPhotoUrl }
              : {};

        saved = await api.updateItem(editing.id, {
          version: editing.version,
          name: cleanName,
          category: category !== '' ? category : null,
          quantity: parsedQty,
          note: cleanNote !== '' ? cleanNote : null,
          ...photoPatch,
        });
      }

      setLocalPhotos((prev) => {
        const next = { ...prev };
        if (draftPhotoUrl === null || draftPhotoUrl === undefined) {
          delete next[saved.id];
        } else if (draftLocalPath !== '') {
          next[saved.id] = draftLocalPath;
        }
        return next;
      });

      setSheetOpen(false);
      void Taro.showToast({ title: editing === null ? '已记下物品' : '物品已更新', icon: 'none' });
      itemsQ.reload();
    } catch (e: unknown) {
      setFormErr(e instanceof Error ? e.message : '保存没成功，请稍后再试');
      itemsQ.reload();
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = (item: Item): void => {
    void Taro.showModal({
      title: '删除物品',
      content: `确定从个人物品库里删除「${item.name}」吗？`,
      confirmText: '删除',
      confirmColor: '#e5484d',
    }).then(async (res) => {
      if (!res.confirm) return;
      try {
        await api.deleteItem(item.id);
        setLocalPhotos((prev) => {
          if (prev[item.id] === undefined) return prev;
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        void Taro.showToast({ title: '已删除', icon: 'none' });
        itemsQ.reload();
      } catch (e: unknown) {
        void Taro.showToast({
          title: e instanceof Error ? e.message : '删除失败，请重试',
          icon: 'none',
        });
      }
    });
  };

  const draftPreviewSrc =
    draftLocalPath !== '' ? draftLocalPath : typeof draftPhotoUrl === 'string' ? draftPhotoUrl : '';

  return (
    <View className="personal-items">
      <SectionTitle icon="camera">我的物品库 · 仅自己可见（{items.length}）</SectionTitle>

      <View className="personal-items__toolbar">
        <View className="cl-toolbar__btn" onClick={openCreate}>
          <Icon name="plus" size={14} />
          <Text>记一件物品</Text>
        </View>
        <Text
          className={`chip chip--tiny ${!mineOnly ? 'chip--on' : 'chip--plain'}`}
          onClick={() => setMineOnly((v) => !v)}
        >
          {mineOnly ? '只看自己的' : '含代管家人'}
        </Text>
      </View>

      <View className="filter-bar filter-bar--compact" style={{ marginBottom: 10 }}>
        <Text
          className={`chip chip--tiny ${selectedCategory === '' ? 'chip--on' : 'chip--plain'}`}
          onClick={() => setSelectedCategory('')}
        >
          全部
        </Text>
        {ITEM_CATEGORIES.map((c) => (
          <Text
            key={c}
            className={`chip chip--tiny ${selectedCategory === c ? 'chip--on' : 'chip--plain'}`}
            onClick={() => setSelectedCategory(selectedCategory === c ? '' : c)}
          >
            {c}
          </Text>
        ))}
      </View>

      {itemsQ.loading ? (
        <Loading text="读取个人物品…" />
      ) : itemsQ.error ? (
        <ErrorBox message={itemsQ.error} onRetry={itemsQ.reload} />
      ) : visibleItems.length === 0 ? (
        <Empty
          text={
            selectedCategory === ''
              ? '还没有记下个人物品，点「记一件物品」给衣物或常用物件拍张照存起来'
              : `「${selectedCategory}」分类里还没有物品`
          }
        />
      ) : (
        <View className="personal-items__list">
          {visibleItems.map((it) => {
            const photoSrc = resolveItemPhotoSrc(it, localPhotos);
            const hasPhoto = photoSrc !== '';
            return (
              <View key={it.id} className="card card--flush personal-item-card">
                <View className="personal-item-card__row">
                  {hasPhoto ? (
                    <Image
                      className="personal-item-card__thumb"
                      src={photoSrc}
                      mode="aspectFill"
                      onClick={() =>
                        previewPhotos(previewUrls.length > 0 ? previewUrls : [photoSrc], photoSrc)
                      }
                    />
                  ) : (
                    <View
                      className="personal-item-card__thumb personal-item-card__thumb--empty"
                      onClick={() => openEdit(it)}
                    >
                      <Icon name="camera" size={20} />
                      <Text className="personal-item-card__thumb-hint">配图</Text>
                    </View>
                  )}

                  <View className="personal-item-card__body">
                    <View className="personal-item-card__title-line">
                      <Text className="personal-item-card__name">{it.name}</Text>
                      {it.quantity > 1 ? (
                        <Text className="personal-item-card__qty">×{it.quantity}</Text>
                      ) : null}
                    </View>

                    <View className="personal-item-card__meta">
                      {it.category !== undefined && it.category !== '' ? (
                        <Text className="chip chip--tiny chip--plain">{it.category}</Text>
                      ) : null}
                      {it.note !== undefined && it.note !== '' ? (
                        <Text className="personal-item-card__note">{it.note}</Text>
                      ) : null}
                    </View>
                  </View>

                  <View className="personal-item-card__ops">
                    <Text className="personal-item-card__op" onClick={() => openEdit(it)}>
                      编辑
                    </Text>
                    <Text
                      className="personal-item-card__op personal-item-card__op--danger"
                      onClick={() => confirmDelete(it)}
                    >
                      删除
                    </Text>
                  </View>
                </View>
              </View>
            );
          })}
        </View>
      )}

      {sheetOpen ? (
        <View className="sheet-root">
          <View
            className="sheet-mask"
            onClick={() => !saving && !uploadingPhoto && setSheetOpen(false)}
          />
          <View className="sheet sheet--tall">
            <View className="sheet__head">
              <Text className="sheet__title">
                {editing === null ? '记一件个人物品' : '编辑个人物品'}
              </Text>
              <View
                className="sheet__close"
                onClick={() => !saving && !uploadingPhoto && setSheetOpen(false)}
              >
                <Icon name="close" size={15} />
              </View>
            </View>

            <ScrollView scrollY className="sheet__scroll sheet__scroll--tall">
              <View className="field">
                <Text className="field__label">物品名称</Text>
                <Input
                  className="input"
                  value={name}
                  maxlength={64}
                  placeholder="比如：防晒薄外套、孩子晕车药"
                  onInput={(e) => setName(e.detail.value)}
                />
              </View>

              <View className="field">
                <Text className="field__label">分类（选填）</Text>
                <View className="filter-bar filter-bar--compact">
                  {ITEM_CATEGORIES.map((c) => (
                    <Text
                      key={c}
                      className={`chip chip--tiny ${category === c ? 'chip--on' : 'chip--plain'}`}
                      onClick={() => setCategory(category === c ? '' : c)}
                    >
                      {c}
                    </Text>
                  ))}
                </View>
              </View>

              <View className="field">
                <Text className="field__label">数量</Text>
                <View className="personal-item-form__qty">
                  <View className="personal-item-form__qty-btn" onClick={() => stepQuantity(-1)}>
                    <Text>-</Text>
                  </View>
                  <Input
                    className="input personal-item-form__qty-input"
                    type="number"
                    value={quantity}
                    maxlength={4}
                    onInput={(e) => setQuantity(e.detail.value)}
                  />
                  <View className="personal-item-form__qty-btn" onClick={() => stepQuantity(1)}>
                    <Text>+</Text>
                  </View>
                </View>
              </View>

              <View className="field">
                <Text className="field__label">物品照片（选填）</Text>
                {draftPreviewSrc !== '' ? (
                  <View className="personal-item-form__photo-wrap">
                    <Image
                      className="personal-item-form__photo"
                      src={draftPreviewSrc}
                      mode="aspectFill"
                      onClick={() => previewPhotos([draftPreviewSrc], draftPreviewSrc)}
                    />
                    <View className="personal-item-form__photo-ops">
                      <Text
                        className="personal-item-form__photo-btn"
                        onClick={uploadingPhoto ? undefined : () => void handlePickPhoto()}
                      >
                        {uploadingPhoto ? '上传中…' : '换一张照片'}
                      </Text>
                      <Text
                        className="personal-item-form__photo-btn personal-item-form__photo-btn--danger"
                        onClick={uploadingPhoto || saving ? undefined : handleClearPhoto}
                      >
                        清除图片
                      </Text>
                    </View>
                  </View>
                ) : (
                  <View
                    className={`personal-item-form__upload-btn ${uploadingPhoto ? 'personal-item-form__upload-btn--busy' : ''}`}
                    onClick={uploadingPhoto ? undefined : () => void handlePickPhoto()}
                  >
                    <Icon name="camera" size={16} />
                    <Text>{uploadingPhoto ? '正在上传照片…' : '拍照或从相册选图'}</Text>
                  </View>
                )}
              </View>

              <View className="field">
                <Text className="field__label">备注（选填）</Text>
                <Textarea
                  className="input outfit-textarea"
                  value={note}
                  maxlength={256}
                  placeholder="比如：出发前一晚再检查一次"
                  onInput={(e) => setNote(e.detail.value)}
                />
              </View>

              {formErr !== '' ? <Text className="form-error">{formErr}</Text> : null}
            </ScrollView>

            <View className="sheet__ops">
              <View
                className="btn btn--ghost sheet__op"
                onClick={() => !saving && !uploadingPhoto && setSheetOpen(false)}
              >
                取消
              </View>
              <View
                className={`btn sheet__op ${saving || uploadingPhoto ? 'btn--busy' : ''}`}
                onClick={saving || uploadingPhoto ? undefined : () => void handleSave()}
              >
                {saving ? '保存中…' : uploadingPhoto ? '等照片传完…' : '保存'}
              </View>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export default ItemsPage;
