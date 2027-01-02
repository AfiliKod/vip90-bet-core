import { useTranslation } from '../../i18n';
import { PageContainer, EmptyState, Button } from '../../ds';

/** 404. The HTTP status itself comes from the server (seo/http.js + routes.json). */
export default function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <PageContainer narrow>
      <EmptyState
        icon="search_off"
        headingLevel={1}
        title={t('ux.notFound.title')}
        description={t('ux.notFound.body')}
        action={(
          <div className="flex flex-wrap justify-center gap-2">
            <Button to="/" icon="home">{t('ux.notFound.home')}</Button>
            <Button to="/catalog" variant="secondary" icon="apps">{t('shell.nav.catalog')}</Button>
          </div>
        )}
      />
    </PageContainer>
  );
}
