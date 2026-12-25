/**
 * 按天穿搭面板（挂载在行程详情「清单」Tab 内）
 * ============================================================================
 * 对接后端 `outfit` 域（PRIVATE 私有域）：
 *   · 展示当前行程的穿搭方案，按「第 1 天 / 第 2 天 / … / 未指定天数」分组；
 *   · 新建 / 编辑时填写名称、选择行程第几天、多选个人物品库衣物/配饰、写备注；
 *   · 若个人物品库里还没有想穿的衣服，支持在弹层内直接加一件衣物再勾选；
 *   · 删除前弹二次确认框；只读行程下隐藏所有写入口。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Input, ScrollView, Text, Textarea, View } from '@tarojs/components';
import Taro from '@tarojs/taro';

import { api } from '../api/index';
import type { Item, Outfit } from '../api/types';
import { useAsync } from '../hooks/useAsync';
import { buildTripDayOptions, groupOutfitsByDay } from '../utils/outfitDay';
import { Icon } from './Icon';
import { Empty, ErrorBox, Loading } from './Loading';

export interface OutfitPanelProps {
  tripId: string;
  familyId: string;
  startDate?: string;
  endDate?: string;
  readonly?: boolean;
  onCountChange?: (count: number) => void;
}

/** 衣物与配饰排在个人物品库最前面，方便挑选穿搭时一眼找到 */
function sortItemsForOutfit(items: readonly Item[]): Item[] {
  const rank = (category?: string): number => {
    if (category === '衣物') return 0;
    if (category === '洗护' || category === '其他') return 1;
    return 2;
  };
  return [...items].sort((a, b) => rank(a.category) - rank(b.category));
}

export function OutfitPanel({
  tripId,
  familyId,
  startDate,
  endDate,
  readonly = false,
  onCountChange,
}: OutfitPanelProps) {
  const outfitsQ = useAsync(
    useCallback(() => api.listOutfits({ tripId }), [tripId]),
    [tripId],
  );
  const itemsQ = useAsync(
    useCallback(() => api.listItems({ mineOnly: true }), []),
    [],
  );

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Outfit | null>(null);
  const [name, setName] = useState('');
  const [dayIndex, setDayIndex] = useState<number | undefined>(undefined);
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [itemFilter, setItemFilter] = useState<'ALL' | 'CLOTHES'>('ALL');
  const [newItemName, setNewItemName] = useState('');
  const [addingItem, setAddingItem] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState('');

  useEffect(() => {
    if (outfitsQ.data !== undefined && onCountChange !== undefined) {
      onCountChange(outfitsQ.data.length);
    }
  }, [outfitsQ.data, onCountChange]);

  const outfits = outfitsQ.data ?? [];
  const allItems = useMemo(() => sortItemsForOutfit(itemsQ.data ?? []), [itemsQ.data]);
  const hasClothesCategory = useMemo(
    () => allItems.some((it) => it.category === '衣物'),
    [allItems],
  );
  const visibleItems = useMemo(
    () =>
      itemFilter === 'CLOTHES' && hasClothesCategory
        ? allItems.filter((it) => it.category === '衣物')
        : allItems,
    [allItems, hasClothesCategory, itemFilter],
  );

  const groups = useMemo(
    () => groupOutfitsByDay(outfits, { startDate, endDate }),
    [outfits, startDate, endDate],
  );

  const dayOptions = useMemo(
    () => buildTripDayOptions({ startDate, endDate }, editing?.dayIndex ?? 0),
    [startDate, endDate, editing?.dayIndex],
  );

  const openCreate = (): void => {
    if (readonly) return;
    setEditing(null);
    setName('');
    setDayIndex(1);
    setSelectedItemIds([]);
    setNote('');
    setItemFilter('ALL');
    setNewItemName('');
    setFormErr('');
    setSheetOpen(true);
    itemsQ.reload();
  };

  const openEdit = (outfit: Outfit): void => {
    if (readonly) return;
    setEditing(outfit);
    setName(outfit.name);
    setDayIndex(outfit.dayIndex);
    setSelectedItemIds([...outfit.itemIds]);
    setNote(outfit.note ?? '');
    setItemFilter('ALL');
    setNewItemName('');
    setFormErr('');
    setSheetOpen(true);
    itemsQ.reload();
  };

  const toggleItem = (id: string): void => {
    setSelectedItemIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const quickAddClothingItem = async (): Promise<void> => {
    const clean = newItemName.trim();
    if (clean === '' || addingItem) return;
    setAddingItem(true);
    setFormErr('');
    try {
      const created = await api.createItem({
        familyId,
        name: clean,
        category: '衣物',
        quantity: 1,
      });
      setNewItemName('');
      setSelectedItemIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      itemsQ.reload();
    } catch (e: unknown) {
      setFormErr(e instanceof Error ? e.message : '添加衣物失败，请重试');
    } finally {
      setAddingItem(false);
    }
  };

  const handleSave = async (): Promise<void> => {
    const cleanName = name.trim();
    if (cleanName === '') {
      setFormErr('请先写一个穿搭名字，比如「海边防晒装」');
      return;
    }
    if (saving) return;

    setSaving(true);
    setFormErr('');
    const cleanNote = note.trim();

    try {
      if (editing === null) {
        await api.createOutfit({
          familyId,
          tripId,
          name: cleanName,
          ...(dayIndex !== undefined ? { dayIndex } : {}),
          ...(cleanNote !== '' ? { note: cleanNote } : {}),
          itemIds: selectedItemIds,
        });
      } else {
        await api.updateOutfit(editing.id, {
          version: editing.version,
          name: cleanName,
          dayIndex: dayIndex ?? null,
          note: cleanNote !== '' ? cleanNote : null,
          itemIds: selectedItemIds,
        });
      }
      setSheetOpen(false);
      void Taro.showToast({ title: editing === null ? '穿搭已添加' : '穿搭已保存', icon: 'none' });
      outfitsQ.reload();
    } catch (e: unknown) {
      setFormErr(e instanceof Error ? e.message : '保存失败，请稍后重试');
      outfitsQ.reload();
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = (outfit: Outfit): void => {
    if (readonly) return;
    void Taro.showModal({
      title: '删除穿搭',
      content: `确定删除「${outfit.name}」？`,
      confirmText: '删除',
      confirmColor: '#e5484d',
    }).then(async (res) => {
      if (!res.confirm) return;
      try {
        await api.deleteOutfit(outfit.id);
        void Taro.showToast({ title: '已删除', icon: 'none' });
        outfitsQ.reload();
      } catch (e: unknown) {
        void Taro.showToast({
          title: e instanceof Error ? e.message : '删除失败，请重试',
          icon: 'none',
        });
      }
    });
  };

  if (outfitsQ.loading) return <Loading text="读取穿搭安排…" />;
  if (outfitsQ.error) return <ErrorBox message={outfitsQ.error} onRetry={outfitsQ.reload} />;

  return (
    <>
      {!readonly && (
        <View className="cl-toolbar">
          <View className="cl-toolbar__btn" onClick={openCreate}>
            <Icon name="plus" size={14} />
            <Text>添加穿搭</Text>
          </View>
          <Text className="muted" style={{ fontSize: 12 }}>
            仅自己可见，按天配好每天要穿的衣服
          </Text>
        </View>
      )}

      {groups.length === 0 ? (
        <Empty
          text={
            readonly
              ? '这次旅行没有安排穿搭'
              : '还没有安排穿搭，点上方「添加穿搭」给每天配好要穿的衣服'
          }
        />
      ) : (
        <View className="cl-sections">
          {groups.map((group) => (
            <View key={group.key} className="card card--flush cl-section">
              <View className="cl-section__head">
                <View className="cl-section__title-wrap">
                  <Text className="cl-section__title">{group.title}</Text>
                  {group.dateLabel !== undefined && (
                    <Text className="cl-section__tag">{group.dateLabel}</Text>
                  )}
                </View>
                <View className="cl-section__right">
                  <Text className="cl-section__count">{group.outfits.length} 套</Text>
                </View>
              </View>

              <View className="cl-section__body">
                {group.outfits.map((outfit) => {
                  const items = outfit.items ?? [];
                  return (
                    <View key={outfit.id} className="outfit-row">
                      <View className="outfit-row__head">
                        <Text className="outfit-row__name">{outfit.name}</Text>
                        {!readonly && (
                          <View className="outfit-row__ops">
                            <Text className="outfit-row__op" onClick={() => openEdit(outfit)}>
                              编辑
                            </Text>
                            <Text
                              className="outfit-row__op outfit-row__op--danger"
                              onClick={() => confirmDelete(outfit)}
                            >
                              删除
                            </Text>
                          </View>
                        )}
                      </View>

                      {items.length > 0 ? (
                        <View className="outfit-row__items">
                          {items.map((it) => (
                            <Text key={it.id} className="chip chip--tiny chip--plain">
                              {it.name}
                            </Text>
                          ))}
                        </View>
                      ) : outfit.itemCount > 0 ? (
                        <Text className="outfit-row__meta">已选 {outfit.itemCount} 件衣物</Text>
                      ) : (
                        <Text className="outfit-row__meta">暂未选衣物</Text>
                      )}

                      {outfit.note !== undefined && outfit.note !== '' && (
                        <Text className="outfit-row__note">{outfit.note}</Text>
                      )}
                    </View>
                  );
                })}
              </View>
            </View>
          ))}
        </View>
      )}

      {sheetOpen && !readonly && (
        <View className="sheet-root">
          <View className="sheet-mask" onClick={() => !saving && setSheetOpen(false)} />
          <View className="sheet sheet--tall">
            <View className="sheet__head">
              <Text className="sheet__title">{editing === null ? '添加穿搭' : '编辑穿搭'}</Text>
              <View className="sheet__close" onClick={() => !saving && setSheetOpen(false)}>
                <Icon name="close" size={15} />
              </View>
            </View>

            <ScrollView scrollY className="sheet__scroll sheet__scroll--tall">
              <View className="field">
                <Text className="field__label">穿搭名称</Text>
                <Input
                  className="input"
                  placeholder="比如：海边防晒这一套、赶车轻便装"
                  value={name}
                  maxlength={64}
                  onInput={(e) => setName(e.detail.value)}
                />
              </View>

              <View className="field">
                <Text className="field__label">穿在哪一天</Text>
                <View className="outfit-chips">
                  <Text
                    className={`chip chip--tiny ${dayIndex === undefined ? 'chip--on' : 'chip--plain'}`}
                    onClick={() => setDayIndex(undefined)}
                  >
                    未指定天数
                  </Text>
                  {dayOptions.map((opt) => (
                    <Text
                      key={opt.dayIndex}
                      className={`chip chip--tiny ${dayIndex === opt.dayIndex ? 'chip--on' : 'chip--plain'}`}
                      onClick={() => setDayIndex(opt.dayIndex)}
                    >
                      {opt.label}
                    </Text>
                  ))}
                </View>
              </View>

              <View className="field">
                <View className="row-between" style={{ marginBottom: 6 }}>
                  <Text className="field__label" style={{ marginBottom: 0 }}>
                    选要穿的衣物和配饰（已选 {selectedItemIds.length} 件）
                  </Text>
                  {hasClothesCategory && (
                    <View className="outfit-filter">
                      <Text
                        className={`chip chip--tiny ${itemFilter === 'CLOTHES' ? 'chip--on' : 'chip--plain'}`}
                        onClick={() => setItemFilter('CLOTHES')}
                      >
                        只看衣物
                      </Text>
                      <Text
                        className={`chip chip--tiny ${itemFilter === 'ALL' ? 'chip--on' : 'chip--plain'}`}
                        onClick={() => setItemFilter('ALL')}
                      >
                        全部
                      </Text>
                    </View>
                  )}
                </View>

                {itemsQ.loading ? (
                  <Text className="muted" style={{ fontSize: 12.5 }}>
                    正在读取个人物品…
                  </Text>
                ) : itemsQ.error ? (
                  <Text className="form-error">{itemsQ.error}</Text>
                ) : visibleItems.length === 0 ? (
                  <Text className="muted" style={{ fontSize: 12.5 }}>
                    个人物品库里还没有物品，下面可以直接新加一件衣物
                  </Text>
                ) : (
                  <View className="outfit-chips">
                    {visibleItems.map((it) => {
                      const picked = selectedItemIds.includes(it.id);
                      return (
                        <Text
                          key={it.id}
                          className={`chip chip--tiny ${picked ? 'chip--on' : 'chip--plain'}`}
                          onClick={() => toggleItem(it.id)}
                        >
                          {picked ? `✓ ${it.name}` : it.name}
                        </Text>
                      );
                    })}
                  </View>
                )}

                <View className="add-row outfit-quick-add">
                  <Input
                    className="add-row__input"
                    placeholder="物品库没有？输入衣物名直接加上"
                    value={newItemName}
                    maxlength={64}
                    onInput={(e) => setNewItemName(e.detail.value)}
                  />
                  <View
                    className={
                      newItemName.trim() !== '' && !addingItem
                        ? 'add-row__btn'
                        : 'add-row__btn add-row__btn--off'
                    }
                    onClick={addingItem ? undefined : () => void quickAddClothingItem()}
                  >
                    <Text style={{ color: '#fff', fontSize: 13, fontWeight: 550 }}>
                      {addingItem ? '…' : '加上'}
                    </Text>
                  </View>
                </View>
              </View>

              <View className="field">
                <Text className="field__label">备注（选填）</Text>
                <Textarea
                  className="input outfit-textarea"
                  placeholder="比如：早晚风大带件薄外套、鞋子要穿防滑的"
                  value={note}
                  maxlength={200}
                  onInput={(e) => setNote(e.detail.value)}
                />
              </View>

              {formErr !== '' && <Text className="form-error">{formErr}</Text>}
            </ScrollView>

            <View className="sheet__ops">
              <View
                className="btn btn--ghost sheet__op"
                onClick={() => !saving && setSheetOpen(false)}
              >
                取消
              </View>
              <View
                className={`btn sheet__op ${saving ? 'btn--busy' : ''}`}
                onClick={saving ? undefined : () => void handleSave()}
              >
                {saving ? '保存中…' : '保存穿搭'}
              </View>
            </View>
          </View>
        </View>
      )}
    </>
  );
}
