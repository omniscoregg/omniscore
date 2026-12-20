// ============================================================
//  tournaments.js — Pick'em de tournois (format "finals")
//  Proposé uniquement sur les phases "Playoffs" (bracket, 8 équipes ou plus),
//  et seulement avant le début du tournoi.
//  Le joueur choisit les 2 finalistes et le vainqueur :
//    +5 pts par finaliste trouvé
//    +15 pts pour le vainqueur (+20 si le tournoi compte 16 équipes ou plus)
//  La résolution est faite par le Worker omniscore-resolver (v5.2).
// ============================================================

const TOURN_CACHE_URL    = 'https://omniscore-cache.omniscoregg.workers.dev';
const TOURN_FREE_LIMIT   = 3;  // pick'ems de tournoi gratuits par saison (illimité en Premium)
const TOURN_MIN_TEAMS    = 8;
const TOURN_BIG_TEAMS    = 16;
const TOURN_FINALIST_PTS = 5;
const TOURN_WINNER_PTS   = 15;
const TOURN_WINNER_PTS_BIG = 20;

function tournEscape(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Phase éligible au pick'em : "Playoffs", avec bracket, au moins 8 équipes
function isPickemTournament(t) {
  return /playoff/i.test(t?.name || '') && t?.has_bracket === true && (t?.teams || []).length >= TOURN_MIN_TEAMS;
}

// Le pick'em ferme au début du tournoi
function isTournamentStarted(t) {
  return !!t?.begin_at && new Date(t.begin_at) <= new Date();
}

function tournMaxPoints(teamCount) {
  return 2 * TOURN_FINALIST_PTS + (teamCount >= TOURN_BIG_TEAMS ? TOURN_WINNER_PTS_BIG : TOURN_WINNER_PTS);
}

// ----------------------------------------------------------
//  Récupérer les tournois en cours + à venir
// ----------------------------------------------------------
async function fetchTournaments(gameKey) {
  const cfg = EsportAPI?.GAME_CONFIG?.[gameKey];
  if (!cfg) return [];

  try {
    const [running, upcoming] = await Promise.all([
      fetch(`${TOURN_CACHE_URL}?type=tournaments&status=running&slug=${cfg.slug}&per_page=10`).then(r => r.json()).catch(() => []),
      fetch(`${TOURN_CACHE_URL}?type=tournaments&status=upcoming&slug=${cfg.slug}&per_page=10`).then(r => r.json()).catch(() => []),
    ]);

    const all = [...(Array.isArray(running) ? running : []), ...(Array.isArray(upcoming) ? upcoming : [])];
    return all.filter(isPickemTournament);
  } catch(e) {
    console.error('[Tournaments] fetchTournaments:', e);
    return [];
  }
}

// ----------------------------------------------------------
//  Sauvegarder un pick'em (création uniquement, jamais modifié ensuite)
//  createdAtServer : heure du serveur, imposée par les règles Firestore
//  (le Worker annule un pick'em créé après le début du tournoi).
// ----------------------------------------------------------
async function saveTournamentPrediction(uid, t, gameKey, finalists, winner) {
  await firebase.firestore()
    .collection('tournament_predictions')
    .doc(`${uid}_${t.id}`)
    .set({
      uid,
      tournamentId:      String(t.id),
      game:              gameKey,
      tournamentName:    t.name || '',
      format:            'finals',
      finalistIds:       finalists.map(f => f.id),
      finalistNames:     finalists.map(f => f.name),
      winnerId:          winner.id,
      winnerName:        winner.name,
      tournamentBeginAt: t.begin_at || null,
      teamCount:         t.teamCount || (t.teams || []).length,
      result:            null,
      points:            0,
      createdAt:         new Date().toISOString(),
      createdAtServer:   firebase.firestore.FieldValue.serverTimestamp(),
    });
}

// ----------------------------------------------------------
//  Lire la prédiction existante
// ----------------------------------------------------------
async function getTournamentPrediction(uid, tournamentId) {
  try {
    const snap = await firebase.firestore()
      .collection('tournament_predictions')
      .doc(`${uid}_${tournamentId}`)
      .get();
    return snap.exists ? snap.data() : null;
  } catch(e) { return null; }
}

// ----------------------------------------------------------
//  Compter les pick'ems de tournoi déjà pris cette saison
//  (seulement le format "finals" non annulé : les anciens pick'em
//   et les pick'em annulés ne comptent pas dans la limite)
// ----------------------------------------------------------
// Petit cache court pour éviter de recompter à chaque changement d'onglet jeu
window._tournCountCache = window._tournCountCache || {}; // uid -> { at, count }
const TOURN_COUNT_CACHE_TTL_MS = 60 * 1000;

async function getSeasonTournamentPredictionsCount(uid, { skipCache = false } = {}) {
  const hit = window._tournCountCache[uid];
  if (!skipCache && hit && (Date.now() - hit.at) < TOURN_COUNT_CACHE_TTL_MS) return hit.count;

  try {
    const seasonStart = window.getCurrentSeasonStart ? window.getCurrentSeasonStart() : new Date(0);
    // Filtre par utilisateur ET par saison directement côté Firestore
    // (nécessite un index composite uid + createdAt — Firestore fournit
    //  le lien de création automatiquement dans la console si besoin).
    const snap = await firebase.firestore()
      .collection('tournament_predictions')
      .where('uid', '==', uid)
      .where('createdAt', '>=', seasonStart.toISOString())
      .get();
    const count = snap.docs.filter(d => {
      const p = d.data();
      return p.format === 'finals' && p.result !== 'cancelled';
    }).length;
    window._tournCountCache[uid] = { at: Date.now(), count };
    return count;
  } catch(e) {
    console.error('[Tournaments] getSeasonTournamentPredictionsCount:', e);
    return 0;
  }
}

// ----------------------------------------------------------
//  Toutes les prédictions de tournoi d'un utilisateur (stats avancées)
// ----------------------------------------------------------
window._tournUserPredsCache = window._tournUserPredsCache || {}; // uid -> { at, data }
const TOURN_USER_PREDS_CACHE_TTL_MS = 60 * 1000;

async function getUserTournamentPredictions(uid) {
  const hit = window._tournUserPredsCache[uid];
  if (hit && (Date.now() - hit.at) < TOURN_USER_PREDS_CACHE_TTL_MS) return hit.data;

  try {
    const snap = await firebase.firestore()
      .collection('tournament_predictions')
      .where('uid', '==', uid)
      .get();
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    window._tournUserPredsCache[uid] = { at: Date.now(), data };
    return data;
  } catch(e) {
    console.error('[Tournaments] getUserTournamentPredictions:', e);
    return [];
  }
}
window.getUserTournamentPredictions = getUserTournamentPredictions;

// ----------------------------------------------------------
//  Afficher la page tournois
// ----------------------------------------------------------
async function showTournamentsPage() {
  // Masquer le contenu principal
  const layout = document.querySelector('.layout');
  if (layout) layout.style.display = 'none';
  const matchTabs = document.querySelector('.match-tabs');
  if (matchTabs) matchTabs.style.display = 'none';

  // Créer ou récupérer le conteneur
  let page = document.getElementById('tournaments-page');
  if (!page) {
    page = document.createElement('div');
    page.id = 'tournaments-page';
    page.className = 'tournaments-page';
    document.body.appendChild(page);
  }

  page.style.display = 'block';
  page.innerHTML = `
    <div class="tourn-header">
      <button class="back-btn" onclick="closeTournamentsPage()">← Retour</button>
      <h2 class="tourn-title">🏆 Tournois</h2>
    </div>
    <div class="tourn-game-tabs" id="tourn-game-tabs"></div>
    <div id="tourn-content" class="tourn-content">
      <div class="lb-loading">Chargement...</div>
    </div>
  `;

  // Générer les onglets de jeux
  const tabs = document.getElementById('tourn-game-tabs');
  const games = Object.entries(EsportAPI.GAME_CONFIG).filter(([, c]) => c.source === 'pandascore');
  let selectedGame = games[0]?.[0];

  tabs.innerHTML = games.map(([key, cfg]) => `
    <button class="tourn-game-tab ${key === selectedGame ? 'active' : ''}"
      onclick="selectTournGame('${key}', this)">
      ${cfg.label}
    </button>
  `).join('');

  await loadTournamentsByGame(selectedGame);
}

function closeTournamentsPage() {
  const page = document.getElementById('tournaments-page');
  if (page) page.remove();
  // Restaurer le layout principal
  const layout = document.querySelector('.layout');
  if (layout) layout.style.display = '';
  // Restaurer les tabs de matchs
  const matchTabsClose = document.querySelector('.match-tabs');
  if (matchTabsClose) matchTabsClose.style.display = '';
}

async function selectTournGame(gameKey, btn) {
  document.querySelectorAll('.tourn-game-tab').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  await loadTournamentsByGame(gameKey);
}

async function loadTournamentsByGame(gameKey) {
  const content = document.getElementById('tourn-content');
  if (!content) return;
  content.innerHTML = '<div class="lb-loading">Chargement des tournois...</div>';

  const tournaments = await fetchTournaments(gameKey);
  const cfg = EsportAPI.GAME_CONFIG[gameKey];
  const colors = window.GENRE_COLORS?.[cfg?.genre] || {};
  const accent = colors.accent || '#a78bfa';
  const user = window.FirebaseService?.getCurrentUser();

  if (tournaments.length === 0) {
    content.innerHTML = '<div class="lb-empty">Aucune phase finale (playoffs) en cours ou à venir pour ce jeu.</div>';
    return;
  }

  let usageBannerHtml = '';
  if (user) {
    const profile = await window.FirebaseService.getUserProfile(user.uid);
    window._tournIsPremium  = !!profile?.premium;
    window._tournSeasonUsed = window._tournIsPremium ? 0 : await getSeasonTournamentPredictionsCount(user.uid);
    usageBannerHtml = window._tournIsPremium
      ? '<div class="tourn-usage-banner premium">👑 Pick\'ems de tournoi illimités</div>'
      : `<div class="tourn-usage-banner">${window._tournSeasonUsed}/${TOURN_FREE_LIMIT} pick'ems de tournoi utilisés cette saison</div>`;
  }

  content.innerHTML = usageBannerHtml + tournaments.map(t => {
    const isRunning = isTournamentStarted(t);
    const date = t.begin_at ? new Date(t.begin_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : '—';

    return `
      <div class="tourn-card" id="tourn-${t.id}">
        <div class="tourn-card-header" style="border-left:3px solid ${accent}">
          <div class="tourn-card-info">
            <span class="tourn-card-name">${tournEscape(t.name)}</span>
            <span class="tourn-card-league">${tournEscape(t.league?.name || '')} · ${date}</span>
          </div>
          <span class="tourn-status-pill ${isRunning ? 'live' : 'upcoming'}">${isRunning ? '🔴 EN COURS' : '📅 À venir'}</span>
        </div>
        <div class="tourn-card-body" id="tourn-body-${t.id}">
          <div class="lb-loading">Chargement prédiction...</div>
        </div>
      </div>
    `;
  }).join('');

  // Charger les prédictions existantes pour chaque tournoi
  if (user) {
    await Promise.all(tournaments.map(t => loadTournamentPredForm({ ...t, gameKey }, user.uid, accent)));
  } else {
    tournaments.forEach(t => {
      const body = document.getElementById(`tourn-body-${t.id}`);
      if (body) body.innerHTML = '<div class="tourn-pending">Connecte-toi pour faire ton pick\'em.</div>';
    });
  }
}

// t : { id, name, teams: [{ id, name, image_url }], begin_at, gameKey, teamCount? }
async function loadTournamentPredForm(t, uid, accent) {
  const body = document.getElementById(`tourn-body-${t.id}`);
  if (!body) return;

  const existing = await getTournamentPrediction(uid, t.id);
  if (existing) {
    body.innerHTML = renderExistingPred(existing, accent);
    return;
  }

  // Le pick'em ferme au début du tournoi
  if (isTournamentStarted(t)) {
    body.innerHTML = '<div class="tourn-locked"><div class="tourn-locked-text">🔒 Pick\'em fermé : le tournoi a commencé.</div></div>';
    return;
  }

  const teams = (t.teams || []).filter(team => team && team.id != null);
  if (teams.length < 2) {
    body.innerHTML = '<div class="tourn-locked"><div class="tourn-locked-text">Les équipes de ce tournoi ne sont pas encore connues.</div></div>';
    return;
  }

  // Limite atteinte (gratuit) et pas encore de prédiction sur CE tournoi → verrouillé
  const isPremium  = !!window._tournIsPremium;
  const seasonUsed = window._tournSeasonUsed || 0;
  if (!isPremium && seasonUsed >= TOURN_FREE_LIMIT) {
    body.innerHTML = renderTournLocked();
    return;
  }

  const teamCount = t.teamCount || teams.length;

  // Store local pour ce tournoi
  window._tournPreds = window._tournPreds || {};
  window._tournPreds[t.id] = {
    t: { id: t.id, name: t.name, begin_at: t.begin_at || null, teamCount, gameKey: t.gameKey || null },
    teams: Object.fromEntries(teams.map(team => [String(team.id), { id: Number(team.id), name: team.name, image_url: team.image_url || null }])),
    finalists: [],   // ids
    winner: null,    // id
  };

  body.innerHTML = `
    <div class="tourn-pred-form" data-tourn-id="${t.id}">
      <div class="tourn-section-title">🎯 Choisis les 2 finalistes</div>
      <div class="tourn-teams-grid" id="finalists-grid-${t.id}">
        ${teams.map(team => renderTeamButton(t.id, team, 'toggleFinalistTeam')).join('')}
      </div>
      <div class="tourn-section-title" style="margin-top:16px">🏆 Choisis le vainqueur parmi tes 2 finalistes</div>
      <div class="tourn-teams-grid" id="winner-grid-${t.id}">
        <div class="tourn-pending">Choisis d'abord tes 2 finalistes.</div>
      </div>
      <div class="tourn-pred-summary" id="summary-${t.id}">
        <span class="tourn-finalists-count">0/2 finalistes</span>
        <span class="tourn-winner-name">Aucun vainqueur</span>
      </div>
      <button class="tourn-confirm-btn" id="confirm-${t.id}" onclick="confirmTournPred('${t.id}')" disabled>
        Confirmer mon pick'em (+${tournMaxPoints(teamCount)} pts max)
      </button>
    </div>
  `;
}

function renderTeamButton(tournId, team, handler) {
  return `
    <button class="tourn-team-btn${handler === 'selectWinnerTeam' ? ' winner-btn' : ''}"
      onclick="${handler}(this, '${tournId}', '${Number(team.id)}')"
      data-team-id="${Number(team.id)}">
      ${team.image_url ? `<img src="${tournEscape(team.image_url)}" class="tourn-team-logo" onerror="this.style.display='none'">` : ''}
      <span class="tourn-team-name">${tournEscape(team.name)}</span>
    </button>`;
}

function renderTournLocked() {
  return `
    <div class="tourn-locked">
      <div class="tourn-locked-text">🔒 Limite de ${TOURN_FREE_LIMIT} pick'ems de tournoi atteinte pour cette saison.</div>
      <button class="premium-cta-btn" onclick="showPremiumModal()">Passer Premium pour des pick'ems illimités</button>
    </div>
  `;
}

const TOURN_CANCEL_LABELS = {
  old_format:         'ancien format de pick\'em, il ne compte pas dans ta limite',
  late:               'créé après le début du tournoi',
  quota:              `limite de ${TOURN_FREE_LIMIT} pick'ems gratuits par saison dépassée`,
  invalid_tournament: 'ce tournoi n\'est pas éligible au pick\'em',
  no_result:          'aucun résultat disponible pour ce tournoi',
};

function renderTournResult(pred) {
  // Ancien format (4 demi-finalistes) : annulé, même si le Worker ne l'a pas encore marqué
  if (pred.format !== 'finals' || pred.result === 'cancelled') {
    const reason = TOURN_CANCEL_LABELS[pred.format !== 'finals' ? 'old_format' : pred.cancelReason];
    return `<div class="tourn-result-badge" style="color:var(--text3)">🚫 Annulé${reason ? ' : ' + reason : ''}</div>`;
  }
  if (pred.result === 'perfect') return `<div class="tourn-result-badge">🏆 Parfait ! +${pred.points} pts</div>`;
  if (pred.result === 'partial') return `<div class="tourn-result-badge">✅ ${pred.points} pts gagnés</div>`;
  if (pred.result === 'wrong')   return '<div class="tourn-result-badge">❌ Manqué</div>';
  return '<div class="tourn-pending">⏳ En attente du résultat</div>';
}

function renderExistingPred(pred, accent) {
  const tag = name => `<span class="tourn-pred-tag" style="border-color:${accent}40;color:${accent}">${tournEscape(name)}</span>`;
  const winnerTag = name => `<span class="tourn-pred-tag winner" style="border-color:#fbbf2440;color:#fbbf24">${tournEscape(name)}</span>`;

  if (pred.format === 'finals') {
    return `
      <div class="tourn-existing-pred">
        <div class="tourn-pred-label">🎯 Tes finalistes :</div>
        <div class="tourn-pred-tags">${(pred.finalistNames || []).map(tag).join('')}</div>
        <div class="tourn-pred-label" style="margin-top:10px">🏆 Ton vainqueur :</div>
        ${winnerTag(pred.winnerName || '?')}
        ${renderTournResult(pred)}
      </div>
    `;
  }

  // Ancien format : 4 demi-finalistes + gagnant (noms)
  return `
    <div class="tourn-existing-pred">
      <div class="tourn-pred-label">🎯 Tes demi-finalistes :</div>
      <div class="tourn-pred-tags">${(pred.semis || []).map(tag).join('')}</div>
      <div class="tourn-pred-label" style="margin-top:10px">🏆 Ton gagnant :</div>
      ${winnerTag(pred.winner || '?')}
      ${renderTournResult(pred)}
    </div>
  `;
}

// ----------------------------------------------------------
//  Interactions formulaire
// ----------------------------------------------------------
function toggleFinalistTeam(btn, tournId, teamId) {
  const store = window._tournPreds?.[tournId];
  if (!store) return;
  const id = Number(teamId);

  if (store.finalists.includes(id)) {
    btn.classList.remove('selected');
    store.finalists = store.finalists.filter(f => f !== id);
    if (store.winner === id) store.winner = null;
  } else {
    if (store.finalists.length >= 2) return; // Max 2
    btn.classList.add('selected');
    store.finalists.push(id);
  }
  renderWinnerGrid(tournId);
  updateTournSummary(tournId);
}

// Le vainqueur se choisit uniquement parmi les 2 finalistes
function renderWinnerGrid(tournId) {
  const store = window._tournPreds?.[tournId];
  const grid  = document.getElementById(`winner-grid-${tournId}`);
  if (!store || !grid) return;
  if (store.finalists.length < 2) {
    grid.innerHTML = '<div class="tourn-pending">Choisis d\'abord tes 2 finalistes.</div>';
    return;
  }
  grid.innerHTML = store.finalists.map(id => renderTeamButton(tournId, store.teams[String(id)], 'selectWinnerTeam')).join('');
  if (store.winner != null) {
    grid.querySelector(`[data-team-id="${store.winner}"]`)?.classList.add('selected');
  }
}

function selectWinnerTeam(btn, tournId, teamId) {
  const store = window._tournPreds?.[tournId];
  if (!store) return;
  const id = Number(teamId);
  if (!store.finalists.includes(id)) return;

  document.querySelectorAll(`#winner-grid-${tournId} .tourn-team-btn`).forEach(b => b.classList.remove('selected'));
  btn.classList.add('selected');
  store.winner = id;
  updateTournSummary(tournId);
}

function updateTournSummary(tournId) {
  const store = window._tournPreds?.[tournId];
  if (!store) return;

  const summary = document.getElementById(`summary-${tournId}`);
  const confirmBtn = document.getElementById(`confirm-${tournId}`);
  if (!summary || !confirmBtn) return;

  const countEl  = summary.querySelector('.tourn-finalists-count');
  const winnerEl = summary.querySelector('.tourn-winner-name');
  if (countEl)  countEl.textContent = `${store.finalists.length}/2 finalistes`;
  if (winnerEl) winnerEl.textContent = store.winner != null ? `Vainqueur : ${store.teams[String(store.winner)]?.name || '?'}` : 'Aucun vainqueur';

  confirmBtn.disabled = store.finalists.length !== 2 || store.winner == null || !store.finalists.includes(store.winner);
}

async function confirmTournPred(tournId) {
  const user = window.FirebaseService?.getCurrentUser();
  if (!user) { showAuthModal('login'); return; }

  const store = window._tournPreds?.[tournId];
  if (!store || store.finalists.length !== 2 || store.winner == null || !store.finalists.includes(store.winner)) return;

  const body = document.getElementById(`tourn-body-${tournId}`);

  // Le tournoi a pu commencer pendant que la page était ouverte
  if (isTournamentStarted(store.t)) {
    if (body) body.innerHTML = '<div class="tourn-locked"><div class="tourn-locked-text">🔒 Pick\'em fermé : le tournoi a commencé.</div></div>';
    return;
  }

  // Re-vérifie la limite au moment de confirmer (sécurité contre plusieurs onglets ouverts)
  // skipCache: on veut le compte réel, pas une valeur en cache de 60s.
  // Le Worker annule de toute façon un 4e pick'em gratuit dans la même saison.
  if (!window._tournIsPremium) {
    const currentCount = await getSeasonTournamentPredictionsCount(user.uid, { skipCache: true });
    if (currentCount >= TOURN_FREE_LIMIT) {
      if (body) body.innerHTML = renderTournLocked();
      return;
    }
  }

  const btn = document.getElementById(`confirm-${tournId}`);
  if (btn) { btn.disabled = true; btn.textContent = 'Sauvegarde...'; }

  const finalists = store.finalists.map(id => store.teams[String(id)]);
  const winner    = store.teams[String(store.winner)];
  const gameKey   = store.t.gameKey;

  try {
    await saveTournamentPrediction(user.uid, store.t, gameKey, finalists, winner);
    window._tournSeasonUsed = (window._tournSeasonUsed || 0) + 1;
    window._tournCountCache[user.uid] = { at: Date.now(), count: window._tournSeasonUsed };
    delete window._tournUserPredsCache[user.uid]; // stats avancées à rafraîchir

    // Son de validation
    if (window.playPredictionSound) playPredictionSound();

    const cfg = EsportAPI.GAME_CONFIG[gameKey];
    const colors = window.GENRE_COLORS?.[cfg?.genre] || {};
    if (body) {
      body.innerHTML = renderExistingPred({
        format: 'finals',
        finalistNames: finalists.map(f => f.name),
        winnerName: winner.name,
        result: null,
      }, colors.accent || '#a78bfa');
    }
  } catch(e) {
    console.error('[Tournaments] confirmTournPred:', e);
    if (btn) { btn.disabled = false; btn.textContent = 'Confirmer mon pick\'em'; }
  }
}

// ----------------------------------------------------------
//  Exposer globalement
// ----------------------------------------------------------
window.showTournamentsPage  = showTournamentsPage;
window.closeTournamentsPage = closeTournamentsPage;
window.selectTournGame      = selectTournGame;
window.toggleFinalistTeam   = toggleFinalistTeam;
window.selectWinnerTeam     = selectWinnerTeam;
window.confirmTournPred     = confirmTournPred;

console.log('[tournaments] chargé ✓');
