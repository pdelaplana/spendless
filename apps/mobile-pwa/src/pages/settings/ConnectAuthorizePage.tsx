import { BasePageLayout, CenterContainer, Content } from '@/components/layouts';
import { LoadingState } from '@/components/shared';
import {
  useMcpAuthorizationRequest,
  useMcpDecideAuthorization,
} from '@/hooks/functions/useMcpAuthorization';
import { ROUTES } from '@/routes/routes.constants';
import { designSystem } from '@/theme/designSystem';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle } from '@ionic/react';
import type React from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import styled from 'styled-components';
import { isFramed } from './isFramed';

export const browserNavigation = {
  assign: (url: string) => window.location.assign(url),
};

const Heading = styled.h2`
  font-size: ${designSystem.typography.fontSize['2xl']};
  font-weight: ${designSystem.typography.fontWeight.bold};
  color: ${designSystem.colors.textPrimary};
  margin: ${designSystem.spacing.lg} 0 ${designSystem.spacing.sm} 0;
  text-align: center;
`;

const Destination = styled.p`
  color: ${designSystem.colors.textSecondary};
  margin: 0 0 ${designSystem.spacing.md} 0;
  text-align: center;
`;

const DestinationLine = styled.p`
  font-size: ${designSystem.typography.fontSize.base};
  color: ${designSystem.colors.textPrimary};
  margin: 0 0 ${designSystem.spacing.md} 0;
  text-align: center;
`;

const Notice = styled.p`
  line-height: 1.6;
  color: ${designSystem.colors.textSecondary};
  margin: ${designSystem.spacing.md} 0 0 0;
`;

const AccessList = styled.ul`
  padding-left: ${designSystem.spacing.lg};
  margin: 0;
  line-height: 1.8;
  color: ${designSystem.colors.textSecondary};
`;

const isNotFound = (error: unknown): boolean =>
  (error as { code?: string } | null)?.code === 'functions/not-found';

const ConnectAuthorizePage: React.FC = () => {
  const { t } = useTranslation();
  const { search } = useLocation();
  const [framed] = useState(isFramed);
  const [decided, setDecided] = useState(false);
  const requestId = framed ? undefined : new URLSearchParams(search).get('request') || undefined;

  const request = useMcpAuthorizationRequest(requestId);
  const decide = useMcpDecideAuthorization();

  const handleDecision = async (approve: boolean) => {
    if (!requestId || decided) {
      return;
    }
    setDecided(true);
    try {
      const { redirectUrl } = await decide.mutateAsync({ requestId, approve });
      browserNavigation.assign(redirectUrl);
    } catch {
      setDecided(false);
      // surfaced through decide.isError; the hook already logs it
    }
  };

  const renderBody = () => {
    if (framed) {
      return <Notice>{t('connectAssistant.errorBody')}</Notice>;
    }

    if (!requestId || (request.isError && isNotFound(request.error))) {
      return (
        <Expired
          title={t('connectAssistant.expiredTitle')}
          body={t('connectAssistant.expiredBody')}
          backLabel={t('connectAssistant.backToApp')}
        />
      );
    }

    if (request.isError) {
      return (
        <>
          <Notice>{t('connectAssistant.errorBody')}</Notice>
          <IonButton expand='block' onClick={() => request.refetch()}>
            {t('connectAssistant.retry')}
          </IonButton>
        </>
      );
    }

    if (request.isPending || !request.data) {
      return <LoadingState />;
    }

    return (
      <>
        <Heading>{t('connectAssistant.heading', { name: request.data.clientName })}</Heading>
        <DestinationLine>
          {t('connectAssistant.destination')} <strong>{request.data.redirectHost}</strong>
        </DestinationLine>

        <IonCard>
          <IonCardHeader>
            <IonCardTitle>{t('connectAssistant.accessTitle')}</IonCardTitle>
          </IonCardHeader>
          <IonCardContent>
            <AccessList>
              <li>{t('connectAssistant.accessRead')}</li>
              <li>{t('connectAssistant.accessWrite')}</li>
              <li>{t('connectAssistant.accessNoDelete')}</li>
            </AccessList>
            <Notice>{t('connectAssistant.dataNotice')}</Notice>
          </IonCardContent>
        </IonCard>

        {decide.isError && <Notice>{t('connectAssistant.errorBody')}</Notice>}
        <IonButton
          expand='block'
          className='ion-margin'
          disabled={decided || decide.isPending}
          onClick={() => handleDecision(true)}
        >
          {t('connectAssistant.approve')}
        </IonButton>
        <IonButton
          expand='block'
          fill='outline'
          className='ion-margin'
          disabled={decided || decide.isPending}
          onClick={() => handleDecision(false)}
        >
          {t('connectAssistant.deny')}
        </IonButton>
      </>
    );
  };

  return (
    <BasePageLayout
      title={t('connectAssistant.title')}
      showBackButton={false}
      showProfileIcon={false}
    >
      <CenterContainer>
        <Content>{renderBody()}</Content>
      </CenterContainer>
    </BasePageLayout>
  );
};

interface IExpiredProps {
  title: string;
  body: string;
  backLabel: string;
}

const Expired: React.FC<IExpiredProps> = ({ title, body, backLabel }) => (
  <>
    <Heading>{title}</Heading>
    <Destination>{body}</Destination>
    <IonButton expand='block' fill='outline' className='ion-margin' routerLink={ROUTES.ROOT}>
      {backLabel}
    </IonButton>
  </>
);

export default ConnectAuthorizePage;
