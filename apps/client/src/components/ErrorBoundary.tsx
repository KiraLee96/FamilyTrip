/**
 * 渲染错误边界 —— 把「整页白屏」换成「错误提示 + 重试」
 * ============================================================================
 * 背景（2026-11-30，P0「行程详情页整页白屏」）：
 *   页面里只要有一个组件在 render 阶段抛错（后端返回了没料到的数据形状、旧快照
 *   缺字段、第三方组件异常……），React 会把整棵页面树卸载 —— 用户看到的就是
 *   整页白屏，且没有任何入口能恢复，只能退出重进。
 *
 *   `useAsync` 只能兜住「请求失败」，兜不住「数据拿到了但渲染时炸了」。所以这里
 *   补一层错误边界：任何未预期的渲染异常都转成可见的错误态，并提供「重试」按钮
 *   （重置边界 → 子树重新挂载 → 重新取数），不用再退出重进。
 *
 * 边界：React 的错误边界**抓不到**事件回调、`setTimeout` 等异步回调里的异常；
 *   那些路径要么已经在各自逻辑里 try/catch，要么由调用方的错误态展示。
 *
 * 用法：
 *   <ErrorBoundary fallback={(retry) => <ErrorBox message="…" onRetry={retry} />}>
 *     <PageContent />
 *   </ErrorBoundary>
 */

import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** 出错时的兜底内容；`retry` 会重置边界并重新挂载子树（触发重新取数） */
  fallback: (retry: () => void) => ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 同时输出纯文本 message，避免小程序自动化/真机把 Error 对象折叠成 {}
    console.error(
      `[ErrorBoundary] 页面渲染出错：${error?.message ?? String(error)}`,
      error?.stack ?? '',
      info.componentStack,
    );
  }

  /** 重置边界：子树会重新挂载，页面内的 useAsync 会重新发请求 */
  private readonly retry = (): void => {
    this.setState({ hasError: false });
  };

  render(): ReactNode {
    if (this.state.hasError) return this.props.fallback(this.retry);
    return this.props.children;
  }
}

export default ErrorBoundary;
