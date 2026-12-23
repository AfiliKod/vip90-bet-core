import { Component } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from '../i18n';
import { PageContainer, ErrorState } from '../ds';

function Fallback({ onRetry }) {
  const { t } = useTranslation();
  return (
    <PageContainer narrow>
      <ErrorState title={t('ux.state.crashTitle')} description={t('ux.state.crashBody')} onRetry={onRetry} retryLabel={t('ux.action.retry')} />
    </PageContainer>
  );
}

class Boundary extends Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(prev) { if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false }); }
  render() {
    if (this.state.failed) return <Fallback onRetry={() => this.setState({ failed: false })} />;
    return this.props.children;
  }
}

/** Catches render errors in a page without taking the shell down; resets on navigation. */
export default function RouteErrorBoundary({ children }) {
  const { pathname } = useLocation();
  return <Boundary resetKey={pathname}>{children}</Boundary>;
}
