export default {
  translation: {
    appName: 'Spendless',
    common: {
      loading: 'Carregando...',
      error: 'Erro',
      success: 'Sucesso',
      errors: {
        default: 'Ocorreu um erro. Por favor, tente novamente mais tarde.',
        signinFailed:
          'Falha no login. Verifique suas credenciais ou entre em contato com o suporte.',
      },
    },
    server: {
      errors: {
        auth: {
          'auth/expired-action-code':
            'O código de redefinição de senha expirou. Por favor, solicite um novo.',
          'auth/invalid-action-code':
            'O código de redefinição de senha é inválido. Por favor, solicite um novo.',
          'auth/user-disabled': 'Esta conta de usuário foi desativada.',
          'auth/user-not-found': 'Conta de usuário não encontrada.',
          'auth/weak-password': 'A senha é muito fraca. Por favor, use uma senha mais forte.',
          'auth/email-already-in-use': 'Este e-mail já está em uso. Por favor, use um diferente.',
          'auth/popup-blocked':
            'O popup foi bloqueado pelo seu navegador. Por favor, permita popups para este site.',
          'auth/popup-closed-by-user': 'O login foi cancelado. Por favor, tente novamente.',
          'auth/cancelled-popup-request': 'Apenas um popup de login pode estar aberto por vez.',
          'auth/account-exists-with-different-credential':
            'Uma conta já existe com o mesmo endereço de e-mail, mas com um método de login diferente.',
        },
      },
    },
    auth: {
      geminiAppHint:
        'O login com o Google não funciona no aplicativo Gemini. Entre com seu e-mail e senha ou conecte o Spendless em gemini.google.com no seu navegador.',
      signout: {
        title: 'Sair',
        message: 'Tem certeza que deseja sair?',
      },
    },
    spending: {
      deleteSpend: 'Excluir Gasto',
      deleteSpendMessage: 'Tem certeza de que deseja excluir este gasto?',
      noPeriodSelected: 'Nenhum período selecionado',
      tapToCreatePeriod: 'Toque para criar um novo período',
      activePeriod: 'Ativo',
      closedPeriod: 'Fechado',
      switchPeriod: 'Trocar período',
      currentPeriod: 'Período atual',
      to: 'até',
      periodClosed: 'Período fechado',
      lastDay: 'Último dia',
      dayRemaining: '{{count}} dia restante',
      daysRemaining: '{{count}} dias restantes',
      spendPerDay: 'Disponível por dia',
      actions: {
        title: 'Ações do Período',
        startNewPeriod: 'Iniciar Novo Período',
        editPeriod: 'Editar Período Atual',
      },
      newSpend: 'Novo Gasto',
      addFirstSpend: 'Adicione Seu Primeiro Gasto',
    },
    periods: {
      title: 'Períodos de Gastos',
      description: '{{startDate}} até {{endDate}}',
      noPeriods: 'Nenhum período de gastos encontrado.',
      currentPeriod: 'Período Atual',
      pastPeriods: 'Períodos Passados',
      noCurrentPeriod: 'Nenhum período ativo',
      noPastPeriods: 'Nenhum período passado encontrado.',
      empty: {
        description: 'Comece a rastrear seus gastos criando seu primeiro período.',
      },
    },
    wallet: {
      noWalletSelected: 'Nenhuma carteira selecionada',
      selectWalletToViewSpending:
        'Por favor, selecione uma carteira para ver os detalhes de gastos.',
      noSpendingInWallet: 'Nenhum gasto nesta carteira',
      noSpendingInWalletDescription:
        'Comece a rastrear gastos em {{walletName}} adicionando sua primeira entrada de gasto.',
      backToSpending: 'Voltar aos Gastos',
      editWallet: 'Editar Carteira',
    },
    insights: {
      title: 'Insights',
      description: 'Explore seus gastos para ver insights e tendências principais',

      // Premium section header
      premiumInsights: 'Insights Premium',
      standardInsights: 'Insights Padrão',

      spendVsBudget: {
        title: 'Gasto vs Orçamento',
        subtitle: 'Acompanhe seus gastos em relação aos orçamentos em períodos',
      },

      aiCheckinCard: {
        title: 'Confira com seu coach financeiro',
        description: 'Obtenha insights de IA personalizados sobre seus gastos',
        viewInsights: 'Ver Insights',
      },

      aiInsights: {
        title: 'Insights de IA',
        checkinsTitle: 'Check-ins',
        subtitle: 'Insights de gastos personalizados com IA',
        premiumRequired: 'Recurso Premium',

        // Actions
        generateNew: 'Gerar Novo Insight',
        generating: 'Gerando insights...',
        generatingMessage: 'Isso pode levar 10-30 segundos',
        enableFeature: 'Ativar Check-in de IA',
        disableFeature: 'Desativar Check-in de IA',
        lastGenerated: 'Último gerado {{date}}',

        // Status
        featureStatus: 'Status do Check-in de IA',
        enabled: 'Ativado',
        disabled: 'Desativado',

        // Filter types
        all: 'Todos',
        weekly: 'Semanal',
        periodEnd: 'Fim do Período',

        // Empty states
        noInsights: 'Ainda sem insights',
        noInsightsDescription: 'Gere seu primeiro insight ou ative insights automáticos',
        featureDisabled: 'Check-in de IA desativado',
        featureDisabledDescription:
          'Ative o Check-in de IA para receber insights semanais e ao fim do período',
        insufficientData: 'Dados insuficientes',
        insufficientDataDescription: 'Adicione mais transações de gastos para gerar insights',

        // Settings
        featureExplanation:
          'Quando ativado, você receberá insights gerados por IA semanalmente (toda segunda-feira) e ao final de cada período de gastos.',
        confirmDisable: 'Tem certeza de que deseja desativar o Check-in de IA?',

        // Detail sections
        overview: 'Visão Geral',
        totalSpending: 'Total de Gastos Analisados',
        transactionCount: 'Transações',
        categoriesAnalyzed: 'Categorias',
        spendingPatterns: 'Padrões de Gastos',
        overallTrend: 'Tendência Geral',
        dayPatterns: 'Padrões por Dia da Semana',
        unusualPurchases: 'Compras Incomuns',
        categoryBreakdown: 'Detalhamento por Categoria',
        topCategories: 'Principais Categorias',
        tagAnalysis: 'Análise de Tags',
        topTags: 'Principais Tags',
        tagCorrelations: 'Correlações de Tags',
        spendingTrends: 'Tendências de Gastos',
        budgetPerformance: 'Desempenho do Orçamento',
        budgetRecommendations: 'Recomendações de Orçamento',
        tagTrends: 'Tendências de Tags',
        periodComparison: 'Comparação de Períodos',
        previousPeriod: 'Período Anterior',
        currentPeriod: 'Período Atual',
        changePercentage: 'Mudança',
        improvements: 'Melhorias',
        concerns: 'Preocupações',
        recommendations: 'Recomendações Acionáveis',

        // Trends
        increasing: 'Aumentando',
        decreasing: 'Diminuindo',
        stable: 'Estável',

        // Feature description (free users)
        featureDescriptionTitle: 'Insights de Gastos com IA',
        featureDescriptionSubtitle: 'Obtenha insights personalizados com Google Gemini AI',
        benefitsList: {
          personalizedAnalysis: 'Análise de gastos personalizada',
          weeklyInsights: 'Insights semanais e ao fim do período',
          recommendations: 'Recomendações com IA',
          categoryBreakdown: 'Detalhamento por categoria e tags',
          historicalTracking: 'Rastreamento histórico de insights',
        },
        upgradeNow: 'Atualizar para Premium',

        // Errors
        generationFailed: 'Falha ao gerar insights',
        rateLimited: 'Aguarde {{minutes}} minutos antes de gerar novamente',
        fetchFailed: 'Falha ao carregar insights',
      },
    },
    meta: {
      title: '{{title}} - {{appName}}',
      defaultTitle: '{{appName}} - Um rastreador de gastos consciente',
    },
    connectedAssistants: {
      title: 'Assistentes conectados',
      settingsItem: 'Assistentes conectados',
      intro:
        'Use um assistente de IA, como o Claude ou o ChatGPT, para adicionar despesas e ver seu progresso.',
      addressLabel: 'Endereço do servidor Spendless',
      copy: 'Copiar endereço',
      copied: 'Endereço copiado',
      copyFailed: 'Não foi possível copiar. Selecione o endereço e copie.',
      stepsTitle: 'Como conectar',
      step1: 'No seu assistente, abra as configurações de conectores ou aplicativos.',
      step2: 'Adicione um conector personalizado e cole o endereço.',
      step3: 'Entre no Spendless e toque em Aprovar.',
      unavailable: 'As conexões com assistentes ainda não estão disponíveis.',
      listTitle: 'Suas conexões',
      connectedOn: 'Conectado em {{date}}',
      lastUsed: 'Último uso em {{date}}',
      neverUsed: 'Ainda não usado',
      disconnect: 'Desconectar',
      confirmTitle: 'Desconectar {{name}}?',
      confirmBody:
        'Ele perderá o acesso aos seus dados do Spendless. Você pode conectá-lo novamente depois.',
      cancel: 'Cancelar',
      disconnected: 'Desconectado',
      emptyTitle: 'Nenhum assistente conectado',
      emptyBody: 'Siga os passos acima para conectar um.',
      error: 'Algo deu errado. Tente novamente.',
      retry: 'Tentar novamente',
    },
    connectAssistant: {
      title: 'Conectar um assistente',
      heading: '{{name}} quer se conectar ao Spendless',
      destination: 'O acesso vai para',
      accessTitle: 'O que isto permite',
      accessRead: 'Ler suas despesas e seu progresso',
      accessWrite: 'Adicionar e editar despesas',
      accessNoDelete: 'Ele não pode excluir despesas',
      dataNotice: 'Seus dados de gastos vão para a empresa que opera este assistente.',
      approve: 'Aprovar',
      deny: 'Recusar',
      expiredTitle: 'Este pedido expirou',
      expiredBody: 'Inicie a conexão novamente a partir do seu assistente.',
      errorBody: 'Algo deu errado. Tente novamente.',
      retry: 'Tentar novamente',
      backToApp: 'Voltar ao Spendless',
    },
    subscription: {
      // Tier names
      essentialsTier: 'Spendless Essentials',
      premiumTier: 'Spendless Premium',

      // Descriptions
      essentialsDescription: 'Plano gratuito com histórico de 30 dias',

      // Premium benefits
      premiumBenefitsTitle: 'Benefícios Premium',
      benefits: {
        unlimitedHistory: 'Histórico de gastos ilimitado',
        aiInsights: 'Insights de gastos com IA do Google Gemini',
        unlimitedWallets: 'Carteiras ilimitadas',
        advancedAnalytics: 'Análises e insights avançados',
      },

      // Upgrade buttons
      upgradeMonthly: 'Atualizar Mensal ($8.99/mês)',
      upgradeAnnual: 'Atualizar Anual ($75/ano)',
      upgradeAnnualSave: 'Atualizar Anual (Economize 30%)',

      // Management
      manageSubscription: 'Gerenciar Assinatura',

      // Expiration
      expiresOn: 'Expira em {{date}}',
      renewsOn: 'Renova em {{date}}',
      subscriptionEndsOn: 'A assinatura termina em {{date}}',

      // Errors
      configurationError: 'Erro de configuração do Stripe. Entre em contato com o suporte.',
      upgradeError: 'Falha ao criar sessão de checkout. Tente novamente.',
      portalError: 'Falha ao abrir portal de assinatura. Tente novamente.',
    },
    pwa: {
      ios: {
        title: 'Instalar Spendless',
        description: 'Adicione à tela inicial para acesso rápido e melhor experiência.',
        step1: 'Toque no botão Compartilhar',
        step2: "Role e toque em 'Adicionar à Tela Inicial'",
        dismiss: 'Agora Não',
      },
    },
    coach: {
      title: 'Coach Financeiro IA',
      newSession: 'Nova Sessão',
      noSessions: 'Nenhuma sessão de coaching ainda',
      noSessionsDescription:
        'Inicie uma nova sessão para obter orientação financeira personalizada.',
      archiveSession: 'Arquivar Sessão',
      archiveSessionMessage: 'Tem certeza que deseja arquivar esta sessão?',
      inputPlaceholder: 'Pergunte ao seu coach financeiro...',
      send: 'Enviar',
      typing: 'Coach está digitando...',
      trial: {
        messagesRemaining: '{{count}} mensagem gratuita restante',
        messagesRemainingPlural: '{{count}} mensagens gratuitas restantes',
        trialEnded: 'Seu período gratuito terminou',
        trialEndedDescription: 'Assine o Premium para sessões de coaching ilimitadas.',
        upgradeNow: 'Assinar Agora',
      },
      context: {
        toggleLabel: 'Compartilhar contexto de gastos',
        toggleDescription:
          'Permite que o coach veja suas transações recentes para conselhos personalizados',
        contextOn: 'Contexto: Ativo',
        contextOff: 'Contexto: Inativo',
      },
      errors: {
        sendFailed: 'Falha ao enviar mensagem. Tente novamente.',
        sessionCreateFailed: 'Falha ao iniciar sessão. Tente novamente.',
        fetchFailed: 'Falha ao carregar sessões.',
      },
    },
    charts: {
      // Títulos de Gráficos
      spendingByCategory: 'Gastos por Categoria',
      balanceOverTime: 'Saldo ao Longo do Tempo',
      spendingByTags: 'Gastos por Tags',
      budgetVsActual: 'Orçamento Total vs Gastos Reais por Período',

      // Rótulos de Eixos
      periods: 'Períodos',
      amount: 'Valor',

      // Rótulos do Velocímetro
      remaining: 'Restante',
      scheduled: 'Agendado',
      spent: 'Gasto',
      daysToGo: 'Dias Restantes',
      remainingBudget: 'Orçamento Restante',

      // Gráfico de Barras
      totalSpend: 'Gasto Total',

      // Gráfico de Orçamento
      budget: 'Orçamento',
      actualSpending: 'Gastos Reais',
      actual: 'Real',
      used: 'Usado',
      overBudgetBy: 'Acima do orçamento em',
      underBudgetBy: 'Abaixo do orçamento em',

      // Gráfico Burndown
      actualRemaining: 'Restante Real',
      projectedRemaining: 'Restante Projetado',
      idealSpendingPath: 'Caminho de Gastos Ideal',

      // Estados Vazios
      noTagsFound: 'Nenhuma tag encontrada nos dados de gastos',
      noDataAvailable: 'Nenhum dado disponível para os períodos selecionados',
    },
  },
};
