/**
 * 我的页 —— 个人账号与设置（纯个人旅行规划工具）
 * ============================================================================
 * 能力：
 *   · 登录状态：展示当前用户；未登录可「重新登录」
 *   · 头像更换：点击头像更换，小程序端支持「微信头像」（Button openType=chooseAvatar），
 *     H5 端走相册；落库 PATCH /auth/me
 *   · 昵称编辑：点击昵称行就地改名，落库 PATCH /auth/me + 本地广播
 */

import { useCallback, useState } from 'react';
import { Text, View, Input, Button } from '@tarojs/components';
import Taro from '@tarojs/taro';

import { api } from '../api/index';
import type { User } from '../api/types';
import { patchSessionUser, retryLogin } from '../api/session';
import { navigate } from '../nav';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { PageLayout } from '../components/PageLayout';
import { SectionTitle } from '../components/shared';
import { useSession } from '../hooks/useSession';
import { useShareCard } from '../hooks/useShareCard';
import { pickAndUploadAvatar, uploadAvatarImage } from '../utils/upload';

export function ProfilePage() {
  useShareCard();
  const user = useSession();

  return (
    <PageLayout title="我的" sub="个人账号与设置">
      <AccountCard user={user} />

      <SectionTitle icon="package">旅行记录</SectionTitle>
      <View className="mgmt-grid">
        <MgmtEntry
          icon="heart"
          label="心愿清单"
          hint="想去的地方"
          onClick={() => navigate('/wishes')}
        />
        <MgmtEntry
          icon="sparkles"
          label="回忆墙"
          hint="出行档案"
          onClick={() => navigate('/memory')}
        />
      </View>

      <View className="card card--flush">
        <Text style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text)' }}>
          关于旅行管家 AllInOne
        </Text>
        <Text
          className="muted"
          style={{ display: 'block', fontSize: 12, lineHeight: 1.7, marginTop: 6 }}
        >
          专注于个人出行规划、行程日程、常备物品清单、预订记录与旅行花销记账，帮你把每一次出发安排得井井有条。
        </Text>
      </View>
    </PageLayout>
  );
}

/** 入口宫格单项 */
function MgmtEntry({
  icon,
  label,
  hint,
  onClick,
}: {
  icon: 'package' | 'map' | 'heart' | 'sparkles';
  label: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <View className="mgmt-entry" onClick={onClick}>
      <Text className="mgmt-entry__icon">
        <Icon name={icon} size={18} />
      </Text>
      <View className="mgmt-entry__body">
        <Text className="mgmt-entry__label">{label}</Text>
        <Text className="mgmt-entry__hint">{hint}</Text>
      </View>
      <Text className="mgmt-entry__chev">
        <Icon name="chevron-right" size={14} />
      </Text>
    </View>
  );
}

/** 账号卡 —— 头像（可更换）+ 昵称 + 时区 + 重新登录 */
function AccountCard({ user }: { user: User | undefined }) {
  const [busy, setBusy] = useState(false);

  const relogin = useCallback(async () => {
    setBusy(true);
    try {
      await retryLogin();
      void Taro.showToast({ title: '已重新登录', icon: 'none' });
    } catch {
      void Taro.showToast({ title: '登录失败，请重试', icon: 'none' });
    } finally {
      setBusy(false);
    }
  }, []);

  if (!user) {
    return (
      <View className="card profile-card">
        <Avatar user={user} size={46} />
        <View className="profile-card__body">
          <Text className="profile-card__name">未登录</Text>
          <Text className="profile-card__sub">登录后可同步你的行程与清单</Text>
        </View>
        <View
          className={`btn btn--ghost ${busy ? 'btn--busy' : ''}`}
          onClick={busy ? undefined : () => void relogin()}
        >
          {busy ? '登录中…' : '重新登录'}
        </View>
      </View>
    );
  }

  return (
    <>
      <View className="card profile-card">
        <AvatarPicker user={user} />
        <View className="profile-card__body">
          <NicknameEditor user={user} />
          <Text className="profile-card__sub">{user.homeTimezone ?? 'Asia/Shanghai'}</Text>
        </View>
        <View
          className={`icon-btn ${busy ? 'icon-btn--busy' : ''}`}
          onClick={busy ? undefined : () => void relogin()}
        >
          <Icon name="link" size={16} />
        </View>
      </View>
      <Text className="muted" style={{ fontSize: 11.5, margin: '-4px 2px 10px' }}>
        点击头像可更换；小程序端可选用微信头像
      </Text>
    </>
  );
}

/** 头像 + 相机徽标；点击（小程序为 chooseAvatar 按钮）触发更换流程 */
function AvatarPicker({ user }: { user: User }) {
  const [busy, setBusy] = useState(false);
  const isWeb = Taro.getEnv() === Taro.ENV_TYPE.WEB;

  /** 上传 → 落库 → 本地广播，三条链路共用同一收尾 */
  const save = useCallback(async (avatarUrl: string) => {
    const updated = await api.updateMe({ avatarUrl });
    patchSessionUser(updated);
    void Taro.showToast({ title: '头像已更新', icon: 'success' });
  }, []);

  const applyTempFile = useCallback(
    async (tempPath: string) => {
      if (tempPath === '') return;
      setBusy(true);
      try {
        const { avatarUrl } = await uploadAvatarImage(tempPath);
        await save(avatarUrl);
      } catch (e: unknown) {
        void Taro.showToast({
          title: e instanceof Error ? e.message : '头像更新失败',
          icon: 'none',
        });
      } finally {
        setBusy(false);
      }
    },
    [save],
  );

  const pickFromAlbum = useCallback(async () => {
    setBusy(true);
    try {
      const { avatarUrl } = await pickAndUploadAvatar();
      await save(avatarUrl);
    } catch (e: unknown) {
      void Taro.showToast({ title: e instanceof Error ? e.message : '头像更新失败', icon: 'none' });
    } finally {
      setBusy(false);
    }
  }, [save]);

  const body = (
    <>
      <Avatar user={user} size={46} />
      <View className="avatar-pick__badge">
        <Icon name="camera" size={11} />
      </View>
    </>
  );

  if (isWeb) {
    return (
      <View
        className={`avatar-pick ${busy ? 'avatar-pick--busy' : ''}`}
        style={{ width: 46, height: 46 }}
        onClick={busy ? undefined : () => void pickFromAlbum()}
      >
        {body}
      </View>
    );
  }

  return (
    <Button
      className={`avatar-pick ${busy ? 'avatar-pick--busy' : ''}`}
      style={{ width: 46, height: 46 }}
      disabled={busy}
      openType="chooseAvatar"
      onChooseAvatar={(e) => {
        // 微信官方头像选择器回调：detail.avatarUrl 为本地临时文件路径
        const detail = e.detail as { avatarUrl?: string };
        if (typeof detail.avatarUrl === 'string') void applyTempFile(detail.avatarUrl);
      }}
    >
      {body}
    </Button>
  );
}

/** 昵称行 —— 常态展示，点击进入就地编辑（Input + 保存/取消） */
function NicknameEditor({ user }: { user: User }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(user.nickname);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const open = useCallback(() => {
    setDraft(user.nickname);
    setErr('');
    setEditing(true);
  }, [user.nickname]);

  const cancel = useCallback(() => {
    setEditing(false);
    setErr('');
  }, []);

  const save = useCallback(async () => {
    const nickname = draft.trim();
    if (nickname === '') {
      setErr('昵称不能为空');
      return;
    }
    if (nickname.length > 64) {
      setErr('昵称最多 64 字');
      return;
    }
    if (nickname === user.nickname) {
      setEditing(false);
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const updated = await api.updateMe({ nickname });
      patchSessionUser(updated);
      void Taro.showToast({ title: '昵称已更新', icon: 'success' });
      setEditing(false);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }, [draft, user.nickname]);

  if (!editing) {
    return (
      <View className="profile-card__name-row" onClick={open}>
        <Text className="profile-card__name">{user.nickname}</Text>
        <View className="icon-btn" style={{ width: 22, height: 22 }}>
          <Icon name="edit" size={12} />
        </View>
      </View>
    );
  }

  return (
    <View style={{ marginTop: 2 }}>
      <View style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Input
          className="add-row__input"
          style={{ height: 32, fontSize: 14 }}
          value={draft}
          onInput={(e) => setDraft(e.detail.value)}
          placeholder="输入昵称"
          focus
        />
        <View
          className={`add-row__btn ${busy ? 'add-row__btn--off' : ''}`}
          style={{ height: 32 }}
          onClick={busy ? undefined : () => void save()}
        >
          {busy ? '…' : '保存'}
        </View>
        <Text className="card__more" onClick={cancel}>
          取消
        </Text>
      </View>
      {err ? <Text className="form-error">{err}</Text> : null}
    </View>
  );
}

export default ProfilePage;
