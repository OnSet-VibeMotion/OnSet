import { Component, type ReactNode } from 'react';

export class RecoveryBoundary extends Component<{ children: ReactNode; resetKey?: string }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    window.onset?.rendererFault?.('component_error');
  }

  componentDidUpdate(previous: Readonly<{ resetKey?: string }>) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey && this.props.resetKey !== undefined)
      this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="recovery-panel" role="alert">
        <p>此处暂时无法显示。</p>
        <button type="button" onClick={() => this.setState({ failed: false })}>
          重新加载
        </button>
      </section>
    );
  }
}
