/** 某个工具渲染时抛了异常,只在它的位置显示提示,别的工具照常能用;否则整页空白,而上次停留的工具又会被记住,刷新也回不来 */
import { Component, type ReactNode } from "react";
import { Btn, Card } from "./ui";

export class ToolBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" data-tool-error>
        <Card title="这个工具出错了">
          <p className="mb-3 text-sm text-cloud">其他工具不受影响。先检查顶部参数栏有没有填错,再点“重试”。</p>
          <Btn onClick={() => this.setState({ error: null })}>重试</Btn>
          <p className="mt-3 break-words font-mono text-xs text-slate2">{error.message}</p>
        </Card>
      </div>
    );
  }
}
