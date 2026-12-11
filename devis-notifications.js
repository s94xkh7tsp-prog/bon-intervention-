(() => {
  const ID = /^[a-f0-9]{64}$/;
  const byId = id => document.getElementById(id);
  const fields = {
    depart: 'qqFrom', destination: 'qqTo', vehicule: 'qqVehiculeMail',
    date: 'qqDateSouhaitee', telephone: 'qqClientTel', email: 'qqEmailMail', nom: 'qqClientNom'
  };
  let pending = new URL(location.href).searchParams.get('devis');
  let loading = false;
  const sw = navigator.serviceWorker;

  const activate = byId('jmActiverDevisMail');
  activate.addEventListener('click', async () => {
    if (!syncActif()) return showToast('Associe d’abord cet iPhone à la synchronisation JM.');
    if (!sw || !('PushManager' in window) || !('Notification' in window)) {
      return showToast('Sur iPhone, ouvre JM depuis son icône sur l’écran d’accueil (iOS 16.4 ou plus récent).');
    }

    activate.disabled = true;
    try {
      if (await Notification.requestPermission() !== 'granted') {
        return showToast('Autorise les notifications JM dans les réglages de l’iPhone.');
      }
      const {publicKey} = await syncApi('/devis-mail/config');
      const registration = await sw.getRegistration();
      if (!registration?.active) throw Error('Application hors ligne non prête');
      const encoded = publicKey.replace(/-/g, '+').replace(/_/g, '/');
      const key = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
      let subscription = await registration.pushManager.getSubscription();
      const oldKey = new Uint8Array(subscription?.options.applicationServerKey || 0);
      if (subscription && (oldKey.length !== key.length || oldKey.some((byte, i) => byte !== key[i]))) {
        await subscription.unsubscribe();
        subscription = null;
      }
      subscription ||= await registration.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: key});
      await syncApi('/devis-mail/abonnement', subscription.toJSON());
      showToast('Alertes de devis activées sur cet appareil.');
    } catch {
      showToast('Activation impossible. Vérifie la connexion et la configuration du serveur JM.');
    } finally {
      activate.disabled = false;
    }
  });

  async function ouvrirDemande() {
    if (!ID.test(pending || '') || loading || !window.JM_PRET || byId('lockScreen').style.display === 'flex') return;
    if (!syncActif()) return showToast('Associe cet appareil à la synchronisation pour ouvrir la demande.');
    const id = pending;
    loading = true;
    try {
      const {champs} = await syncApi('/devis-mail/' + id);
      if (pending !== id || byId('lockScreen').style.display === 'flex') return;
      const draft = Object.values(fields).some(field => byId(field).value.trim()) ||
        ['qqKm', 'qqMailSource'].some(field => byId(field).value.trim());
      if (draft && !window.confirm('Ouvrir cette demande et remplacer la saisie actuelle du devis rapide ?')) {
        pending = null;
      } else {
        QQ_IMPORT_EN_COURS = true;
        try {
          openQuickQuote();
          for (const field of ['qqKm', 'qqMailSource', 'qqRemise', 'qqCtPrestataire', 'qqCtKmRetour', 'qqCampagne']) {
            byId(field).value = '';
          }
          byId('qqValidite').value = '15';
          byId('qqOrigine').selectedIndex = 0;
          for (const field of ['qqNuit', 'qqWe', 'qqAuto', 'qqCamion', 'qqRetour']) byId(field).classList.remove('on');
          document.querySelectorAll('.qqExtraCheck:checked').forEach(box => { box.checked = false; });
          setQqRemiseUnit('euro');
          jmMultiRestaurer('qqMulti', {});
          for (const [key, field] of Object.entries(fields)) byId(field).value = champs[key] || '';
          rvReset(RV_CTX.devis);
          // Prestation transmise par le formulaire : sélectionnée seulement si la valeur existe dans la liste de l'appli.
          // Code interne inchangé (pneu_chg) ; libellé client « Changement de roue » dans Devis rapide seulement.
          // Prestation inconnue ou absente : aucune sélection, le choix reste manuel.
          const prestation = String(champs.prestation || '');
          const selectType = byId('qqType');
          const reconnue = !!prestation && [...selectType.options].some(o => o.value === prestation);
          selectType.value = reconnue ? prestation : '';
          if (reconnue && prestation === 'pneu_chg') {
            const option = [...selectType.options].find(o => o.value === 'pneu_chg');
            if (option) option.text = 'Changement de roue';
          }
          qqSurTypeChange();
          qqEtatDistanceReset();
          byId('qqResult').textContent = '—';
          byId('qqDetail').textContent = '';
          QQ_DERNIER_CALC = null;
        } finally {
          QQ_IMPORT_EN_COURS = false;
        }
        pending = null;
        showToast('Demande importée. Vérifie les informations avant de calculer.');
      }

      const url = new URL(location.href);
      url.searchParams.delete('devis');
      history.replaceState(history.state, '', url);
    } catch (error) {
      showToast(error.message === 'HTTP 404' ? 'Cette demande a expiré ou est introuvable.' :
        'Impossible d’ouvrir la demande. Réessaie depuis la notification avec une connexion active.');
    } finally {
      loading = false;
      if (pending && pending !== id) void ouvrirDemande();
    }
  }

  document.addEventListener('jm-pret', ouvrirDemande);
  document.addEventListener('jm-deverrouille', ouvrirDemande);
  window.addEventListener('online', ouvrirDemande);
  sw?.addEventListener('message', event => {
    if (event.data?.type !== 'JM_DEVIS_MAIL' || !ID.test(event.data.id || '')) return;
    pending = event.data.id;
    void ouvrirDemande();
  });
  void ouvrirDemande();
})();
