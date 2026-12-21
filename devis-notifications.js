(() => {
  const ID = /^[a-f0-9]{64}$/;
  const byId = id => document.getElementById(id);
  const fields = {
    depart: 'qqFrom', destination: 'qqTo', vehicule: 'qqVehiculeMail',
    date: 'qqDateSouhaitee', telephone: 'qqClientTel', email: 'qqEmailMail', nom: 'qqClientNom'
  };
  let pending = new URL(location.href).searchParams.get('devis');
  let pendingTest = new URL(location.href).searchParams.get('test') === '1';
  let loading = false;
  const sw = navigator.serviceWorker;

  const normalBtn = byId('jmActiverDevisMail');
  const testBtn = byId('jmActiverTestIphone');
  const labelTest = testBtn.textContent;
  const labelConfirm = 'Autoriser sur cet iPhone';
  const currentTarget = () => SYNC.url + '\n' + SYNC.deviceId;

  const decodeKey = value => {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(value)) throw Error('clé publique invalide');
    const key = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0));
    if (key.length !== 65 || key[0] !== 4) throw Error('clé publique invalide');
    return key;
  };
  const sameKey = (existing, incoming) => {
    if (!existing) return false;
    const bytes = new Uint8Array(existing);
    return bytes.length === incoming.length && bytes.every((value, i) => value === incoming[i]);
  };

  // ===== VOIE NORMALE : bouton d'origine. Ne touche jamais aux routes de test. =====
  let busyNormal = false;
  async function activerNormal() {
    if (!syncActif()) return showToast('Associe d’abord cet iPhone à la synchronisation JM.');
    if (!sw || !('PushManager' in window) || !('Notification' in window)) {
      return showToast('Sur iPhone, ouvre JM depuis son icône sur l’écran d’accueil (iOS 16.4 ou plus récent).');
    }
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
  }
  normalBtn.addEventListener('click', async () => {
    if (busyNormal) return;
    busyNormal = true;
    normalBtn.disabled = true;
    try {
      await activerNormal();
    } catch {
      showToast('Activation impossible. Vérifie la connexion et la configuration du serveur JM.');
    } finally {
      busyNormal = false;
      normalBtn.disabled = false;
    }
  });

  // ===== VOIE DE TEST : bouton séparé, deux clics, aucun repli vers la voie normale. =====
  let attente = null;   // premier clic réussi : serveur confirmé pour un court instant
  let busyTest = false;
  const resetTest = () => { attente = null; testBtn.textContent = labelTest; };
  const refusTest = () => {
    resetTest();
    showToast('Le serveur n’a pas confirmé le test pour cet iPhone. Aucune permission demandée, rien n’a été envoyé.');
  };

  // Premier clic : vérification seulement. Refus => arrêt net, aucune permission, aucun appel de la voie normale.
  async function verifierTest() {
    if (!syncActif()) return showToast('Aucune synchronisation active. Rien n’a été modifié.');
    if (!sw || !('PushManager' in window) || !('Notification' in window)) {
      return showToast('Ouvre JM depuis son icône sur l’écran d’accueil.');
    }
    const target = currentTarget();
    const config = await syncApi('/test-iphone/configuration');
    if (config?.mode !== 'test' || config?.ready !== true || config?.target !== 'current-device' ||
        currentTarget() !== target || !syncActif()) return refusTest();
    const key = decodeKey(config.publicKey);
    const registration = await sw.getRegistration();
    if (!registration?.active || !registration.pushManager) throw Error('appli non prête');
    const prior = await registration.pushManager.getSubscription();
    if (prior && !sameKey(prior.options?.applicationServerKey, key)) {
      return showToast('Un abonnement existe avec une autre clé. Il n’a pas été modifié.');
    }
    if (currentTarget() !== target || !syncActif()) return;
    attente = {target, key, registration, until: Date.now() + 60000};
    testBtn.textContent = labelConfirm;
    showToast('Serveur de test vérifié. Appuie à nouveau pour autoriser cet iPhone.');
  }

  // Second clic : permission, abonnement de test. Jamais de désabonnement, jamais de voie normale.
  async function confirmerTest() {
    const checked = attente;
    resetTest();
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') return showToast('Permission non accordée. Aucun abonnement envoyé.');
    if (currentTarget() !== checked.target || !syncActif() || checked.until <= Date.now()) {
      return showToast('Vérification expirée. Recommence par vérifier le serveur.');
    }
    const manager = checked.registration.pushManager;
    const prior = await manager.getSubscription();
    if (prior && !sameKey(prior.options?.applicationServerKey, checked.key)) {
      return showToast('Abonnement existant préservé. Inscription de test arrêtée.');
    }
    const subscription = prior || await manager.subscribe({userVisibleOnly: true, applicationServerKey: checked.key});
    if (currentTarget() !== checked.target || !syncActif() || checked.until <= Date.now()) return;
    const result = await syncApi('/test-iphone/abonnement', subscription.toJSON());
    if (result?.ok !== true || result?.mode !== 'test' || result?.target !== 'current-device') {
      return showToast('Inscription de test non confirmée. Aucune alerte n’a été envoyée.');
    }
    showToast('Inscription de test confirmée sur cet iPhone. Aucune alerte envoyée.');
  }

  testBtn.addEventListener('click', async () => {
    if (busyTest) return;
    busyTest = true;
    testBtn.disabled = true;
    try {
      if (attente && attente.until > Date.now() && attente.target === currentTarget()) {
        await confirmerTest();
      } else {
        await verifierTest();
      }
    } catch {
      resetTest();
      showToast('Test impossible. Aucune permission demandée, aucune alerte envoyée.');
    } finally {
      busyTest = false;
      testBtn.disabled = false;
    }
  });

  // Le bouton de test n'apparaît que si le serveur confirme le pilote pour cet iPhone.
  async function afficherTestSiPret() {
    if (!syncActif()) return;
    try {
      const c = await syncApi('/test-iphone/configuration');
      if (c?.ready === true && c.mode === 'test' && c.target === 'current-device') { testBtn.style.display = ''; ajouterBoutonReprise(); ajouterBoutonInjectionTemporaire(); }
    } catch { /* pilote coupé : bouton de test reste caché */ }
  }

  // ===== PILOTE v374 : reprise GET de la demande fictive déjà envoyée (pilote A uniquement) =====
  // Aucun bouton d'injection : l'envoi unique a déjà eu lieu. Aucune lecture automatique ne renvoie de POST.
  const TEST_TRAITES = 'jmTestTraites';       // localStorage : identifiants de demandes de test déjà importées (50 max.)
  const PENDING_CACHE = 'jm-express-pending-v374';
  const PENDING_TTL_MS = 2 * 60 * 60 * 1000;  // dépôt de notification valable 2 heures
  const PENDING_CLES = 'at,id,test';          // seule forme acceptée : identifiant opaque, drapeau, horodatage
  const pendingUrl = () => new URL('__jm_pending_test__', location.href).href;
  let pendingForce = false;                   // reprise manuelle uniquement : ignore le dédoublonnage

  const lireJson = (cle, defaut) => { try { return JSON.parse(localStorage.getItem(cle)) ?? defaut; } catch { return defaut; } };
  const ecrireJson = (cle, valeur) => { try { localStorage.setItem(cle, JSON.stringify(valeur)); } catch { /* stockage indisponible */ } };
  const estTraite = id => lireJson(TEST_TRAITES, []).includes(id);
  function marquerTraite(id) {
    const liste = lireJson(TEST_TRAITES, []);
    if (!liste.includes(id)) ecrireJson(TEST_TRAITES, [...liste, id].slice(-50));
  }

  // Dépôt du service worker : lu seulement s'il a exactement la bonne forme et n'est pas expiré.
  async function lirePendingSW() {
    if (!('caches' in window)) return null;
    const cache = await caches.open(PENDING_CACHE);
    const reponse = await cache.match(pendingUrl());
    if (!reponse) return null;
    const v = await reponse.json().catch(() => null);
    const forme = v && Object.keys(v).sort().join(',') === PENDING_CLES && ID.test(v.id || '') && v.test === true && Number.isFinite(v.at);
    if (!forme || Date.now() - v.at > PENDING_TTL_MS || Date.now() < v.at - 60000) {
      await effacerPendingSW();
      return null;
    }
    return { id: v.id, test: true };
  }
  async function effacerPendingSW() {
    if (!('caches' in window)) return;
    await (await caches.open(PENDING_CACHE)).delete(pendingUrl());
  }

  // Reprise automatique : au retour au premier plan, au déverrouillage, au démarrage. Jamais en boucle.
  async function reprendreEnAttente() {
    if (!pending) {
      const p = await lirePendingSW().catch(() => null);
      if (!p) return;
      if (estTraite(p.id)) return effacerPendingSW().catch(() => {});
      pending = p.id;
      pendingTest = true;
    }
    return ouvrirDemande();
  }

  // Reprise manuelle : identifiant saisi sur A (lu dans D1). Lecture GET seulement, jamais de POST.
  function reprendreDemandeFictive() {
    if (!syncActif()) return showToast('Aucune synchronisation active.');
    const saisie = window.prompt('Identifiant de la demande fictive (64 caractères hexadécimaux, lu dans D1) :', '');
    const id = (saisie || '').trim().toLowerCase();
    if (!ID.test(id)) return showToast('Identifiant invalide. Rien n’a été chargé.');
    pending = id;
    pendingTest = true;
    pendingForce = true;
    void ouvrirDemande();
  }
  function ajouterBoutonReprise() {
    if (SYNC.deviceId !== 'A' || byId('jmReprendreDemandeFictive')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'jmReprendreDemandeFictive';
    b.className = 'ghost';
    b.textContent = 'Reprendre la demande fictive (saisir l’identifiant)';
    b.addEventListener('click', reprendreDemandeFictive);
    testBtn.after(b);
  }

  // ===== PILOTE v376 : injection temporaire à usage unique (pilote A), confirmation, identifiant neuf =====
  const INJECTION_CLE = 'jmInjectionTemporaireV376';
  function injectionDejaUtilisee() { try { return localStorage.getItem(INJECTION_CLE) === 'utilisee'; } catch { return false; } }
  function marquerInjectionUtilisee() { try { localStorage.setItem(INJECTION_CLE, 'utilisee'); } catch { /* stockage indisponible */ } }
  function identifiantNeuf() {
    const octets = new Uint8Array(32); crypto.getRandomValues(octets);
    return [...octets].map(o => o.toString(16).padStart(2, '0')).join('');
  }
  async function envoyerInjectionTemporaire(b) {
    if (injectionDejaUtilisee()) { b.remove(); return; }
    if (!syncActif()) return showToast('Aucune synchronisation active. Rien n’a été envoyé.');
    if (!window.confirm('Envoyer UNE demande fictive « TEST INTERNE - Renault Clio » à cet iPhone ? Une notification de test partira. Aucun client n’est concerné.')) return;
    marquerInjectionUtilisee();
    b.disabled = true;
    b.textContent = 'Injection temporaire utilisée';
    const corps = {
      demande_id: identifiantNeuf(),
      vehicule: 'TEST INTERNE - Renault Clio',
      depart: 'TEST INTERNE',
      destination: 'TEST INTERNE',
      telephone: '000 000 000',
      nom: 'TEST INTERNE',
      prestation: 'depannage'
    };
    try {
      const r = await syncApi('/test-iphone/demande', corps);
      showToast(r?.arret ? 'Demande fictive non envoyée : ' + r.arret : 'Demande fictive envoyée : ' + (r?.envoyes ?? 0) + ' notification(s).');
    } catch {
      showToast('Envoi incertain. Aucun nouvel essai automatique.');
    }
  }
  function ajouterBoutonInjectionTemporaire() {
    if (SYNC.deviceId !== 'A' || byId('jmInjectionTemporaire') || injectionDejaUtilisee()) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'jmInjectionTemporaire';
    b.className = 'ghost';
    b.textContent = 'Injection temporaire (une fois)';
    b.addEventListener('click', () => { if (!b.disabled) envoyerInjectionTemporaire(b); });
    testBtn.after(b);
  }

  // ===== LECTURE DES DEVIS : voie normale ou voie de test selon le drapeau de la notification =====
  async function ouvrirDemande() {
    if (!ID.test(pending || '') || loading || !window.JM_PRET || byId('lockScreen').style.display === 'flex') return;
    if (pendingTest && !pendingForce && estTraite(pending)) { pending = null; pendingTest = false; void effacerPendingSW(); return; }
    if (!syncActif()) return showToast('Associe cet appareil à la synchronisation pour ouvrir la demande.');
    const id = pending;
    const test = pendingTest;
    loading = true;
    try {
      const {champs} = await syncApi(test ? '/test-iphone/demande/' + id : '/devis-mail/' + id);
      if (pending !== id || byId('lockScreen').style.display === 'flex') return;
      const draft = Object.values(fields).some(field => byId(field).value.trim()) ||
        ['qqKm', 'qqMailSource'].some(field => byId(field).value.trim());
      if (draft && !window.confirm('Ouvrir cette demande et remplacer la saisie actuelle du devis rapide ?')) {
        pending = null; pendingTest = false;
        if (test) { marquerTraite(id); void effacerPendingSW(); }
      } else {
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
        const prestation = String(champs.prestation || '');
        const selectType = byId('qqType');
        const reconnue = !!prestation && [...selectType.options].some(o => o.value === prestation);
        selectType.value = reconnue ? prestation : '';
        if (reconnue && prestation === 'pneu_chg') {
          const option = [...selectType.options].find(o => o.value === 'pneu_chg');
          if (option) option.text = 'Changement de roue';
        }
        QQ_IMPORT_EN_COURS = true;   // pas de calcul automatique : le devis reste sans prix
        try { qqSurTypeChange(); } finally { QQ_IMPORT_EN_COURS = false; }
        qqEtatDistanceReset();
        byId('qqResult').textContent = '—';
        byId('qqDetail').textContent = '';
        QQ_DERNIER_CALC = null;
        pending = null; pendingTest = false;
        if (test) { marquerTraite(id); void effacerPendingSW(); }
        showToast(reconnue ? 'Demande importée. Vérifie les informations avant de calculer.' : 'Demande importée sans prestation reconnue : choisis le type d’intervention avant de calculer.');
      }
      const url = new URL(location.href);
      url.searchParams.delete('devis');
      url.searchParams.delete('test');
      history.replaceState(history.state, '', url);
    } catch (error) {
      showToast(error.message === 'HTTP 404' ? 'Cette demande a expiré ou est introuvable.' :
        'Impossible d’ouvrir la demande. Réessaie depuis la notification avec une connexion active.');
    } finally {
      pendingForce = false;
      loading = false;
      if (pending && pending !== id) void ouvrirDemande();
    }
  }

  document.addEventListener('jm-pret', () => void reprendreEnAttente());
  document.addEventListener('jm-deverrouille', () => void reprendreEnAttente());
  window.addEventListener('online', () => void reprendreEnAttente());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void reprendreEnAttente(); });
  window.addEventListener('focus', () => void reprendreEnAttente());
  sw?.addEventListener('message', event => {
    if (event.data?.type !== 'JM_DEVIS_MAIL' || !ID.test(event.data.id || '')) return;
    pending = event.data.id;
    pendingTest = event.data.test === true;
    void ouvrirDemande();
  });
  void afficherTestSiPret();
  void reprendreEnAttente();
})();
