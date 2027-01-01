import { BasePageLayout, CenterContainer, Content } from '@/components/layouts';
import { EmptyState, LoadingState } from '@/components/shared';
import { type McpConnection, useMcpConnections, useMcpRevokeConnection } from '@/hooks/functions';
import { useInfiniteScrollList } from '@/hooks/ui';
import { useAppNotifications } from '@/hooks/ui/useAppNotifications';
import { ROUTES } from '@/routes/routes.constants';
import { designSystem } from '@/theme/designSystem';
import {
  IonAlert,
  IonButton,
  IonCard,
  IonCardContent,
  IonCardHeader,
  IonCardTitle,
  IonInfiniteScroll,
  IonInfiniteScrollContent,
  IonItem,
  IonLabel,
  IonList,
} from '@ionic/react';
import type React from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';

const Intro = styled.p`
  color: ${designSystem.colors.textSecondary};
  line-height: 1.6;
  margin: 0 0 ${designSystem.spacing.md} 0;
`;

const AddressLabel = styled.p`
  color: ${designSystem.colors.textSecondary};
  font-size: 0.875rem;
  margin: 0 0 ${designSystem.spacing.xs} 0;
`;

const Address = styled.code`
  display: block;
  padding: ${designSystem.spacing.sm} ${designSystem.spacing.md};
  background: ${designSystem.colors.gray[100]};
  border-radius: ${designSystem.borderRadius.md};
  word-break: break-all;
  user-select: all;
`;

const Steps = styled.ol`
  padding-left: ${designSystem.spacing.lg};
  margin: 0;
  line-height: 1.8;
  color: ${designSystem.colors.textSecondary};
`;

const ConnectedAssistantsPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  const mcpUrl = import.meta.env.VITE_MCP_URL as string | undefined;
  const { showNotification, showErrorNotification } = useAppNotifications();
  const connectionsQuery = useMcpConnections();
  const revoke = useMcpRevokeConnection();
  const connections = connectionsQuery.data ?? [];
  const { visibleItems, hasMore, handleInfiniteScroll } = useInfiniteScrollList(connections);
  const [toDisconnect, setToDisconnect] = useState<McpConnection | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const formatDate = (iso: string) => new Date(iso).toLocaleDateString(i18n.language);

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(mcpUrl as string);
      showNotification(t('connectedAssistants.copied'));
    } catch {
      showErrorNotification(t('connectedAssistants.copyFailed'));
    }
  };

  const confirmDisconnect = async () => {
    if (!toDisconnect) {
      return;
    }
    const { id } = toDisconnect;
    setToDisconnect(null);
    setRevokingId(id);
    try {
      await revoke.mutateAsync({ connectionId: id });
      showNotification(t('connectedAssistants.disconnected'));
    } catch {
      showErrorNotification(t('connectedAssistants.error'));
    } finally {
      setRevokingId(null);
    }
  };

  const renderConnections = () => {
    if (connectionsQuery.isError) {
      return (
        <>
          <Intro>{t('connectedAssistants.error')}</Intro>
          <IonButton expand='block' onClick={() => connectionsQuery.refetch()}>
            {t('connectedAssistants.retry')}
          </IonButton>
        </>
      );
    }

    if (connectionsQuery.isPending) {
      return <LoadingState />;
    }

    if (connections.length === 0) {
      return (
        <EmptyState
          title={t('connectedAssistants.emptyTitle')}
          description={t('connectedAssistants.emptyBody')}
        />
      );
    }

    return (
      <IonList lines='full'>
        {visibleItems.map((connection) => (
          <IonItem key={connection.id}>
            <IonLabel>
              <h2>{connection.clientName}</h2>
              <p>
                {t('connectedAssistants.connectedOn', { date: formatDate(connection.createdAt) })}
              </p>
              <p>
                {connection.lastUsedAt
                  ? t('connectedAssistants.lastUsed', { date: formatDate(connection.lastUsedAt) })
                  : t('connectedAssistants.neverUsed')}
              </p>
            </IonLabel>
            <IonButton
              slot='end'
              fill='outline'
              color='danger'
              disabled={revokingId === connection.id}
              onClick={() => setToDisconnect(connection)}
            >
              {t('connectedAssistants.disconnect')}
            </IonButton>
          </IonItem>
        ))}
        {hasMore && (
          <IonInfiniteScroll onIonInfinite={handleInfiniteScroll}>
            <IonInfiniteScrollContent />
          </IonInfiniteScroll>
        )}
      </IonList>
    );
  };

  return (
    <BasePageLayout
      title={t('connectedAssistants.title')}
      showBackButton={true}
      showProfileIcon={false}
      defaultBackButtonHref={ROUTES.SETTINGS}
    >
      <CenterContainer>
        <Content>
          <Intro>{t('connectedAssistants.intro')}</Intro>

          {mcpUrl ? (
            <IonCard>
              <IonCardContent>
                <AddressLabel>{t('connectedAssistants.addressLabel')}</AddressLabel>
                <Address>{mcpUrl}</Address>
                <IonButton expand='block' className='ion-margin-top' onClick={copyAddress}>
                  {t('connectedAssistants.copy')}
                </IonButton>
                <h3>{t('connectedAssistants.stepsTitle')}</h3>
                <Steps>
                  <li>{t('connectedAssistants.step1')}</li>
                  <li>{t('connectedAssistants.step2')}</li>
                  <li>{t('connectedAssistants.step3')}</li>
                </Steps>
              </IonCardContent>
            </IonCard>
          ) : (
            <Intro>{t('connectedAssistants.unavailable')}</Intro>
          )}

          <IonCard>
            <IonCardHeader>
              <IonCardTitle>{t('connectedAssistants.listTitle')}</IonCardTitle>
            </IonCardHeader>
            <IonCardContent className='ion-no-padding'>{renderConnections()}</IonCardContent>
          </IonCard>
        </Content>
      </CenterContainer>

      <IonAlert
        isOpen={!!toDisconnect}
        header={t('connectedAssistants.confirmTitle', { name: toDisconnect?.clientName })}
        message={t('connectedAssistants.confirmBody')}
        buttons={[
          {
            text: t('connectedAssistants.cancel'),
            role: 'cancel',
            handler: () => setToDisconnect(null),
          },
          {
            text: t('connectedAssistants.disconnect'),
            role: 'destructive',
            handler: confirmDisconnect,
          },
        ]}
        onDidDismiss={() => setToDisconnect(null)}
      />
    </BasePageLayout>
  );
};

export default ConnectedAssistantsPage;
