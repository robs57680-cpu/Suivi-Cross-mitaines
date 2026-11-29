/* ads.js — Box Score — pubs AdMob via Capacitor
 * Inclure AVANT le script principal :  <script src="ads.js"></script>
 * Sur le web (hors appli iOS / Android), Ads.isSupported() renvoie false : aucune pub, aucun blocage.
 *
 * API :
 *   await Ads.init()                       // une seule fois au démarrage (consentement RGPD inclus)
 *   Ads.isSupported()                      // true seulement dans l'appli native
 *   await Ads.preloadRewarded(placement)   // précharge ; renvoie true si une pub est prête
 *   Ads.isReady(placement)                 // true si cette pub est prête (pour activer un bouton)
 *   await Ads.showRewarded(placement)      // renvoie { rewarded: true|false, reason }
 *   await Ads.showInterstitial()           // pub forcée (espacée automatiquement)
 *   Ads.showPrivacyOptions()               // bouton "Gérer mes choix de confidentialité"
 *   await Ads.showBanner()                 // bandeau fixe en haut de l'appli (en haut de l'appli, la page est décalée dessous)
 *   await Ads.hideBanner()                 // retire le bandeau
 */
(function (global) {
  'use strict';

  // true = pubs de test Google (sans risque). false = vraies pubs (version publiée sur les stores).
  var TEST_MODE = false;

 // IDs de test officiels de Google : toujours une pub, jamais de risque de blocage de compte.
  // Chaque système a ses propres IDs de test (ceux d'iOS ne marchent pas sur Android).
  var TEST_IDS_IOS = {
    reward: 'ca-app-pub-3940256099942544/1712485313',
    interstitial: 'ca-app-pub-3940256099942544/4411468910',
    banner: 'ca-app-pub-3940256099942544/2934735716'
  };
  var TEST_IDS_ANDROID = {
    reward: 'ca-app-pub-3940256099942544/5224354917',
    interstitial: 'ca-app-pub-3940256099942544/1033173712',
    banner: 'ca-app-pub-3940256099942544/9214589741'   // bannière adaptative
  };

  // Tes vrais IDs de blocs (format ca-app-pub-XXXX/YYYY). L'ID d'APPLICATION (avec ~) va dans Info.plist (iOS) / AndroidManifest.xml (Android), pas ici.
  // iOS : inchangé.
  var PROD_IDS_IOS = {
    reward_session_double: 'ca-app-pub-3298314917823396/2994907885',
    reward_daily_bonus: 'ca-app-pub-3298314917823396/9405558512',
    reward_xp_double: 'ca-app-pub-3298314917823396/4700026745',
    reward_unlock_session: 'ca-app-pub-3298314917823396/9588236393',
    reward_shop_coins: 'ca-app-pub-3298314917823396/5255219652',
    reward_challenge_double: 'ca-app-pub-3298314917823396/6089596627', // défis de la semaine (2026-11-27)
    banner_top: 'ca-app-pub-3298314917823396/8950922084'   // bloc de type « Bannière » (le bandeau fixe en haut)
  };
  // Android : à créer dans AdMob (Applications > ajouter l'appli Android > blocs d'annonces), puis coller les IDs ici.
  var PROD_IDS_ANDROID = {
    reward_session_double: 'ca-app-pub-3298314917823396/7759832179',
    reward_daily_bonus: 'ca-app-pub-3298314917823396/5159774902',
    reward_xp_double: 'ca-app-pub-3298314917823396/5241480043',
    reward_unlock_session: 'ca-app-pub-3298314917823396/5876079875',
    reward_shop_coins: 'ca-app-pub-3298314917823396/9641945399',
    reward_challenge_double: 'ca-app-pub-3298314917823396/8946860108', // défis de la semaine (2026-11-27)
    banner_top: 'ca-app-pub-3298314917823396/6099441156'
  };

  function isAndroid() {
    try { var C = global.Capacitor; return !!(C && C.getPlatform && C.getPlatform() === 'android'); } catch (e) { return false; }
  }

  var LOAD_TIMEOUT_MS = 15000;
  var INTERSTITIAL_MIN_INTERVAL_MS = 4 * 60 * 1000; // au plus une pub forcée toutes les 4 min

  var plugin = null;
  var adsAllowed = false;       // false si le consentement interdit les pubs
  var initDone = false;
  var loadedPlacement = null;   // placement de la pub récompensée actuellement préchargée
  var loadingPromise = null;
  var rewardedFlag = false;
  var pendingShow = null;
  var lastInterstitial = 0;
  var bannerOn = false;
  var adH = 0;
  var privacyOptionsStatus = 'UNKNOWN'; // 'REQUIRED' | 'NOT_REQUIRED' | 'UNKNOWN'

  function getPlugin() {
    var C = global.Capacitor;
    if (C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.AdMob) {
      return C.Plugins.AdMob;
    }
    return null;
  }

  function adIdFor(placement) {
    var android = isAndroid();
    if (TEST_MODE) {
      var T = android ? TEST_IDS_ANDROID : TEST_IDS_IOS;
      if (placement === 'banner_top') return T.banner;
      return placement === 'interstitial_free' ? T.interstitial : T.reward;
    }
    var id = (android ? PROD_IDS_ANDROID : PROD_IDS_IOS)[placement];
    return (id && id.indexOf('ca-app-pub-') === 0) ? id : null; // null = ID pas encore renseigné : pas de pub, pas de plantage
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new Error('timeout')); }, ms);
      promise.then(function (v) { clearTimeout(t); resolve(v); },
                   function (e) { clearTimeout(t); reject(e); });
    });
  }

  function finishShow(reason) {
    var p = pendingShow;
    pendingShow = null;
    loadedPlacement = null;
    var ok = rewardedFlag;
    rewardedFlag = false;
    if (p) p.resolve({ rewarded: ok, reason: ok ? 'ok' : (reason || 'dismissed') });
  }

  async function init() {
    if (initDone) return adsAllowed;
    initDone = true;
    plugin = getPlugin();
    if (!plugin) return false;
    try {
      await plugin.initialize({});
      // Consentement RGPD (UMP) + message IDFA configurés dans AdMob > Confidentialité et messages
      var info = await plugin.requestConsentInfo();
      if (info.isConsentFormAvailable && info.status === 'REQUIRED') {
        await plugin.showConsentForm();
        info = await plugin.requestConsentInfo();
      }
      privacyOptionsStatus = info.privacyOptionsRequirementStatus || 'UNKNOWN';
      adsAllowed = info.canRequestAds !== false;
      console.log('[Ads] consentement', info.status, '→ adsAllowed =', adsAllowed);

      plugin.addListener('onRewardedVideoAdReward', function () { rewardedFlag = true; });
      plugin.addListener('onRewardedVideoAdDismissed', function () { finishShow('dismissed'); });
      plugin.addListener('onRewardedVideoAdFailedToShow', function () { finishShow('show_failed'); });
      // Bandeau : on décale la page de la hauteur réelle du bandeau (variable CSS --adh utilisée par index.html)
      plugin.addListener('bannerAdSizeChanged', function (info) { setAdHeight(info && info.height); });
      plugin.addListener('bannerAdFailedToLoad', function (err) { console.warn('[Ads] bannerAdFailedToLoad', err); setAdHeight(0); });
    } catch (e) {
      console.warn('[Ads] init échouée', e);
      adsAllowed = false;
    }
    return adsAllowed;
  }

  function isSupported() { return !!getPlugin() && adsAllowed; }

  function isReady(placement) { return isSupported() && loadedPlacement === placement; }

  async function preloadRewarded(placement) {
    if (!isSupported()) return false;
    if (loadedPlacement === placement) return true;
    if (!adIdFor(placement)) return false;
    if (loadingPromise) { try { await loadingPromise; } catch (e) {} if (loadedPlacement === placement) return true; }
    loadingPromise = withTimeout(
      plugin.prepareRewardVideoAd({ adId: adIdFor(placement), isTesting: TEST_MODE }),
      LOAD_TIMEOUT_MS
    ).then(function () { loadedPlacement = placement; return true; })
     .catch(function (e) { console.warn('[Ads] preloadRewarded échoué pour', placement, e); loadedPlacement = null; return false; })
     .then(function (ok) { loadingPromise = null; return ok; });
    return loadingPromise;
  }

  async function showRewarded(placement) {
    if (!isSupported()) return { rewarded: false, reason: 'unsupported' };
    if (loadedPlacement !== placement) {
      var ok = await preloadRewarded(placement);
      if (!ok) return { rewarded: false, reason: 'no_ad' };
    }
    rewardedFlag = false;
    return new Promise(function (resolve) {
      pendingShow = { resolve: resolve };
      plugin.showRewardVideoAd().catch(function () { finishShow('show_failed'); });
    });
  }

  async function showInterstitial() {
    if (!isSupported()) return false;
    if (Date.now() - lastInterstitial < INTERSTITIAL_MIN_INTERVAL_MS) return false;
    if (!adIdFor('interstitial_free')) return false; // pas de bloc interstitiel en production
    try {
      await withTimeout(plugin.prepareInterstitial({ adId: adIdFor('interstitial_free'), isTesting: TEST_MODE }), LOAD_TIMEOUT_MS);
      await plugin.showInterstitial();
      lastInterstitial = Date.now();
      return true;
    } catch (e) { console.warn('[Ads] showInterstitial échoué', e); return false; }
  }

  // Le bandeau est posé tout en haut (sous l'encoche) et TOUTE la page est décalée vers le bas de sa hauteur (variable CSS --adh, ajoutée à la zone de sécurité --sat dans index.html).
  function setAdHeight(px) {
    try {
      var h = Number(px) || 0;
      var root = document.documentElement;
      if (h > 0) root.style.setProperty('--adh', h + 'px');
      else root.style.removeProperty('--adh');
      adH = h;
    } catch (e) {}
  }

  async function showBanner() {
    if (!isSupported() || bannerOn) return false;
    if (!adIdFor('banner_top')) return false;
    try {
      await plugin.showBanner({
        adId: adIdFor('banner_top'),
        adSize: 'ADAPTIVE_BANNER', // bannière adaptative à la largeur de l'écran
        position: 'TOP_CENTER',
        margin: 0,
        isTesting: TEST_MODE
      });
      bannerOn = true;
      setTimeout(function () { if (bannerOn && !adH) setAdHeight(50); }, 2500); // secours si la hauteur n'est pas annoncée
      return true;
    } catch (e) { console.warn('[Ads] showBanner échoué', e); setAdHeight(0); return false; }
  }

  async function hideBanner() {
    if (!plugin) return;
    try { await plugin.removeBanner(); } catch (e) {}
    bannerOn = false;
    setAdHeight(0);
  }

  // true sauf si Google indique explicitement que le choix n'est pas exigé pour cet utilisateur
  function hasPrivacyOptions() { return !!getPlugin() && privacyOptionsStatus !== 'NOT_REQUIRED'; }

  async function showPrivacyOptions() {
    if (!plugin) return;
    try { await plugin.showPrivacyOptionsForm(); } catch (e) { console.warn('[Ads] showPrivacyOptionsForm échoué', e); }
  }

  global.Ads = {
    init: init,
    isSupported: isSupported,
    isReady: isReady,
    preloadRewarded: preloadRewarded,
    showRewarded: showRewarded,
    showInterstitial: showInterstitial,
    showBanner: showBanner,
    hideBanner: hideBanner,
    showPrivacyOptions: showPrivacyOptions,
    hasPrivacyOptions: hasPrivacyOptions
  };
})(window);
