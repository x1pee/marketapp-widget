(() => {
  const host = window.chrome?.webview;
  const grid = document.getElementById('gifts');
  const empty = document.getElementById('empty');
  const status = document.getElementById('status');
  const dot = document.getElementById('dot');
  const clock = document.getElementById('clock');
  const returnList = document.getElementById('returns-list');
  const returnCard = document.getElementById('return-card');
  const marketHeading = document.querySelector('.market-heading');
  const returns = document.querySelector('.returns');
  const returnNote = document.getElementById('returns-note');
  const showReturns = document.getElementById('show-returns');
  const dealsOnly = document.getElementById('deals-only');
  const dealCount = document.getElementById('deal-count');
  const dealMarker = document.getElementById('deal-marker');
  let benchmarks = new Map();
  let onlyHot = false;
  let returnState = { scanning: true };
  let haveFeed = false;
  const returnRows = new Map();
  const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
  let serverOffset = 0;
  let lastFeed = 0;
  const pin = document.getElementById('pin');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const entries = new Map();
  const artwork = new WeakMap();
  const visible = new Set();
  const detailRequests = new Map();
  const assets = new Map();
  const replayPause = 10_000;
  const timeFormat = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  let nextRequestAt = 0;
  let downloads = 0;
  const viewport = new IntersectionObserver(records => {
    let delay = 0;
    for (const { target, isIntersecting } of records) {
      const entry = artwork.get(target);
      if (!entry) continue;
      if (!isIntersecting) {
        visible.delete(entry);
        releasePlayer(entry);
        continue;
      }
      visible.add(entry);
      if (entry.revealed) continue;
      entry.revealed = true;
      entry.nextAt = performance.now() + 420 + delay;
      if (reducedMotion.matches || document.hidden) continue;
      target.animate(
        [{ opacity: .35, transform: 'translateY(9px) scale(.977)' }, { opacity: 1, transform: 'none' }],
        { duration: 420, delay, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' }
      );
      delay = Math.min(delay + 24, 160);
    }
  }, { threshold: .12 });

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function displayPrice(value) {
    const nanos = Math.round(Number(value) * 1e9);
    if (!(nanos > 0)) return '—';
    const cents = Math.floor((nanos + 5_000_000) / 10_000_000);
    return cents ? (cents / 100).toFixed(2) : '<0.01';
  }

  function markDeal(card) {
    const gift = card.gift;
    const rate = Number(gift.price ?? gift.exactDay ?? gift.day);
    const key = gift.name.replace(/\s*#\s*[\d ,]+$/, '').trim().toLowerCase();
    const ref = benchmarks.get(key);
    let tag = 'normal';
    const info = [gift.name + ' · ' + rate + ' TON в день'];
    if (gift.end) info.push('Окончание аренды · ' + new Date(gift.end).toLocaleString('ru-RU'));
    if (ref?.floor > 0 && rate > 0) {
      // The square root limits how much a high Black asking price can raise the rental budget.
      const base = 0.04 * Math.sqrt(ref.floor / 60);
      const ceiling = Math.min(0.06, base, ref.median ? 0.8 * ref.median : Infinity);
      if (rate <= ceiling + 1e-12) tag = 'hot';
      else if (rate >= 0.1 && rate >= base * 2 && (!ref.median || rate >= ref.median * 1.25)) tag = 'high';
      if (tag === 'hot') info.push(ref.median
        ? 'Сочный лот · на ' + Math.round(100 * (1 - rate / ref.median)) + '% ниже медианы'
        : 'Сочный лот · низкая ставка для Black');
      if (tag === 'high') info.push('Высокая ставка для этой коллекции');
      info.push('Ориентир MarketApp для Black · ' + ref.floor + ' TON');
      if (ref.median) info.push('Медиана за 7 дней · ' + displayPrice(ref.median) + ' TON в день');
    }
    if (card.node.dataset.deal !== tag) {
      card.node.dataset.deal = tag;
      if (tag === 'hot') card.art.append(dealMarker.content.firstElementChild.cloneNode(true));
      else card.art.querySelector('.deal-marker')?.remove();
    }
    const link = card.link || card.node;
    const description = info.join('\n');
    if (link.title !== description) link.title = description;
  }

  function filterDeals() {
    const matches = new Set();
    let shown = 0;
    for (const [id, entry] of entries) {
      const hot = entry.node.dataset.deal === 'hot';
      if (hot) matches.add(id);
      const hide = onlyHot && !hot;
      if (entry.node.hidden !== hide) entry.node.hidden = hide;
      if (!hide) shown++;
    }
    for (const [id, row] of returnRows) if (row.node.dataset.deal === 'hot') matches.add(id);
    setText(dealCount, String(matches.size));
    if (haveFeed) {
      empty.hidden = shown > 0;
      setText(empty, shown ? '' : onlyHot ? 'Сочных лотов пока нет. Продолжаем следить за лентой.' :
        'Сейчас нет подарков с фоном Black до 0,15 TON.');
    }
    setReturnCount();
  }

  dealsOnly.addEventListener('click', () => {
    onlyHot = !onlyHot;
    dealsOnly.setAttribute('aria-pressed', String(onlyHot));
    filterDeals();
  });

  function displayCountdown() {
    const now = Date.now() + serverOffset;
    if (dot.dataset.state === 'live' && Date.now() - lastFeed > 5000) {
      dot.dataset.state = 'offline';
      setText(status, 'Ждём ответа MarketApp…');
    }
    const offline = dot.dataset.state !== 'live';
    setText(marketHeading, offline && entries.size ? 'Последние данные' : 'Доступны сейчас');
    for (const { gift, node, timer, digits, date } of returnRows.values()) {
      if (node.hidden) continue;
      const seconds = Math.ceil((gift.end - now) / 1000);
      let state = 'waiting';
      let text;
      if (gift.liveSince && !offline) {
        state = 'live';
        text = 'Доступен';
      } else if (seconds <= 0 || gift.liveSince) {
        state = 'pending';
        text = offline || gift.stale ? 'Нет связи' : 'Проверяем…';
      } else {
        if (seconds <= 60) state = 'soon';
        const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
        text = parts.map(n => String(n).padStart(2, '0')).join(':');
      }
      if (timer.dataset.state !== state) timer.dataset.state = state;
      setText(digits, text);
      setText(date, state === 'live' ? 'Появился в ленте' :
        dateFormat.format(gift.end) + ' · ' + timeFormat.format(gift.end) + (gift.stale ? ' · уточняем' : ''));
    }
  }

  function setReturnCount() {
    const expanded = showReturns.getAttribute('aria-expanded') === 'true';
    const matched = [...returnList.children].filter(node => !onlyHot || node.dataset.deal === 'hot');
    const count = matched.length;
    showReturns.hidden = count <= 3;
    setText(showReturns, expanded ? 'Свернуть' : 'Все ' + count);
    const visibleRows = new Set(expanded ? matched : matched.slice(0, 3));
    for (const node of returnList.children) {
      const hide = !visibleRows.has(node);
      if (node.hidden !== hide) node.hidden = hide;
    }
    const { scanning, historyError } = returnState;
    const loading = !returnRows.size && scanning && !historyError;
    returns.dataset.loading = String(loading);
    returnNote.hidden = count > 0 && !historyError;
    setText(returnNote, historyError ? 'История временно недоступна. Повторяем запрос…' :
      loading ? 'Ищем ближайшие окончания аренды…' : onlyHot ? 'Среди ближайших пока нет сочных лотов.' :
      'Подходящих аренд пока не найдено.');
    displayCountdown();
  }

  showReturns.addEventListener('click', () => {
    showReturns.setAttribute('aria-expanded', String(showReturns.getAttribute('aria-expanded') !== 'true'));
    setReturnCount();
  });

  function renderReturns(message) {
    const ids = new Set(message.list.map(gift => gift.id));
    for (const [id, row] of returnRows) {
      if (ids.has(id)) continue;
      removeCard(row);
      returnRows.delete(id);
    }
    let cursor = returnList.firstElementChild;
    for (const gift of message.list) {
      let row = returnRows.get(gift.id);
      if (!row) {
        const node = returnCard.content.firstElementChild.cloneNode(true);
        node.href = 'https://marketapp.org/nft/' + gift.id + '/?to=rent';
        const timer = node.querySelector('time');
        const art = node.querySelector('.return-art');
        const poster = createPoster('return-thumb');
        art.append(poster);
        row = { node, art, poster, timer, digits: timer.querySelector('span'),
          title: node.querySelector('.return-title'), date: node.querySelector('.return-date'),
          amount: node.querySelector('.return-price span') };
        returnRows.set(gift.id, row);
        watchCard(row, node);
      }
      row.gift = gift;
      row.details = gift;
      if (row.poster.getAttribute('src') !== gift.image) row.poster.src = gift.image;
      markDeal(row);
      row.timer.dateTime = new Date(gift.end).toISOString();
      setText(row.title, gift.name);
      setText(row.amount, displayPrice(gift.price));
      if (cursor === row.node) cursor = cursor.nextElementSibling;
      else if (row.node.parentNode === returnList && returnList.moveBefore) returnList.moveBefore(row.node, cursor);
      else returnList.insertBefore(row.node, cursor);
    }
    returnState = message;
    filterDeals();
  }

  function dailyPrice() {
    const node = document.createElement('span');
    node.className = 'prices';
    const caption = document.createElement('span');
    caption.className = 'price-label';
    caption.textContent = '/день';
    const value = document.createElement('strong');
    const amount = document.createElement('span');
    amount.className = 'price-amount';
    const crystal = document.createElement('img');
    crystal.className = 'price-crystal';
    crystal.src = 'crystal.svg';
    crystal.alt = 'TON';
    value.append(crystal, amount);
    node.append(value, caption);
    return { node, amount, crystal, value };
  }

  function createPoster(className) {
    const poster = document.createElement('img');
    poster.className = className;
    poster.alt = '';
    poster.loading = 'lazy';
    poster.decoding = 'async';
    return poster;
  }

  function create(gift) {
    const node = document.createElement('article');
    node.className = 'gift';
    node.dataset.id = gift.id;
    const link = document.createElement('a');
    link.className = 'gift-link';
    link.href = 'https://marketapp.org/nft/' + gift.id + '/?to=rent';
    const art = document.createElement('span');
    art.className = 'art';
    const poster = createPoster('poster');
    const days = document.createElement('span');
    days.className = 'days';
    const day = dailyPrice();
    art.append(poster, days, day.node);
    const name = document.createElement('span');
    name.className = 'name';
    link.append(art, name);
    const telegram = document.createElement('a');
    telegram.className = 'telegram';
    telegram.textContent = 'В Telegram';
    telegram.hidden = true;
    node.append(link, telegram);
    const entry = { id: gift.id, node, link, art, poster, days, name, day, telegram };
    watchCard(entry, link);
    return entry;
  }

  function watchCard(entry, link) {
    entry.nextAt = entry.detailsAt = 0;
    artwork.set(entry.node, entry);
    viewport.observe(entry.node);
    const replayOnHover = () => {
      if (!entry.playing && !entry.loading && entry.details && visible.has(entry)) entry.nextAt = 0;
    };
    link.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') replayOnHover(); });
    link.addEventListener('focus', () => { if (link.matches(':focus-visible')) replayOnHover(); });
  }

  function removeCard(entry) {
    visible.delete(entry);
    releasePlayer(entry);
    viewport.unobserve(entry.node);
    artwork.delete(entry.node);
    entry.node.remove();
  }

  function setPrice(slot, amount) {
    setText(slot.amount, displayPrice(amount));
    slot.crystal.hidden = !amount;
    slot.value.title = amount ? amount + ' TON' : '';
  }

  function update(entry, gift) {
    const signature = JSON.stringify(gift);
    if (entry.signature === signature) return;
    entry.signature = signature;
    entry.gift = gift;
    if (gift.image && entry.poster.getAttribute('src') !== gift.image) entry.poster.src = gift.image;
    setText(entry.name, gift.name);
    markDeal(entry);
    const days = gift.minDays && gift.maxDays
      ? (gift.minDays === gift.maxDays ? gift.minDays : gift.minDays + '–' + gift.maxDays) + ' дн.'
      : '';
    setText(entry.days, days);
    entry.days.hidden = !days;
    setPrice(entry.day, gift.exactDay || gift.day);
  }

  function render(gifts) {
    const ids = new Set(gifts.map(gift => gift.id));
    for (const [id, entry] of entries) {
      if (ids.has(id)) continue;
      removeCard(entry);
      entries.delete(id);
    }
    let cursor = grid.firstElementChild;
    for (const gift of gifts) {
      let entry = entries.get(gift.id);
      if (!entry) {
        entry = create(gift);
        entries.set(gift.id, entry);
      }
      update(entry, gift);
      if (entry.node === cursor) {
        cursor = cursor.nextElementSibling;
      } else if (entry.node.parentNode === grid && typeof grid.moveBefore === 'function') {
        grid.moveBefore(entry.node, cursor);
      } else {
        grid.insertBefore(entry.node, cursor);
      }
    }
    haveFeed = true;
    filterDeals();
  }

  function finish(entry) {
    entry.playing = false;
    entry.art.classList.remove('playing');
    entry.nextAt = performance.now() + replayPause;
  }

  function releasePlayer(entry) {
    entry.loading?.abort();
    entry.fallback?.cancel();
    entry.fallback = null;
    if (entry.playing) finish(entry);
    entry.player?.destroy();
    entry.player = null;
    entry.art.querySelector('.motion')?.remove();
  }

  function playFallback(entry) {
    entry.playing = true;
    const motion = entry.poster.animate(
      [{ scale: '1' }, { scale: '1.075' }, { scale: '1' }],
      { duration: 720, easing: 'ease-in-out' }
    );
    entry.fallback = motion;
    motion.onfinish = () => {
      entry.fallback = null;
      finish(entry);
    };
  }

  function playLoaded(entry) {
    entry.playing = true;
    entry.art.classList.add('playing');
    entry.player.goToAndPlay(0, true);
  }

  async function loadPlayer(entry) {
    const controller = new AbortController();
    entry.loading = controller;
    downloads++;
    const url = entry.details.asset;
    try {
      let data = assets.get(url);
      if (!data) {
        const response = await fetch('/animation?u=' + encodeURIComponent(url), { signal: controller.signal });
        if (!response.ok) throw new Error('animation');
        data = await response.json();
        if (assets.size >= 24) assets.delete(assets.keys().next().value);
        assets.set(url, data);
      }
      if (controller.signal.aborted) return;
      const motion = document.createElement('span');
      motion.className = 'motion';
      motion.setAttribute('aria-hidden', 'true');
      entry.art.append(motion);
      const current = lottie.loadAnimation({
        container: motion,
        renderer: 'svg',
        loop: false,
        autoplay: false,
        animationData: structuredClone(data),
        rendererSettings: { preserveAspectRatio: 'xMidYMid slice' }
      });
      entry.player = current;
      current.addEventListener('complete', () => { if (entry.player === current) finish(entry); });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('animation')), 4500);
        const fail = () => { clearTimeout(timer); reject(new Error('animation')); };
        controller.signal.addEventListener('abort', fail, { once: true });
        current.addEventListener('data_failed', fail);
        current.addEventListener('error', fail);
        current.addEventListener('DOMLoaded', () => {
          if (!current.totalFrames || !motion.querySelector('svg')) return fail();
          clearTimeout(timer);
          resolve();
        });
      });
      if (!controller.signal.aborted) playLoaded(entry);
    } catch {
      if (!controller.signal.aborted) {
        entry.player?.destroy();
        entry.player = null;
        entry.art.querySelector('.motion')?.remove();
        entry.assetRetryAt = performance.now() + 60_000;
        playFallback(entry);
      }
    } finally {
      entry.loading = null;
      downloads--;
    }
  }

  function tick() {
    if (document.hidden || !host) return;
    const now = performance.now();
    for (const [id, deadline] of detailRequests) {
      if (deadline > now) continue;
      detailRequests.delete(id);
      const entry = entries.get(id);
      if (entry) entry.detailsAt = now + 30_000;
    }
    for (const entry of visible) {
      if (dot.dataset.state === 'live' && !entry.details && !detailRequests.has(entry.id) && entry.detailsAt <= now &&
          detailRequests.size < 2 && nextRequestAt <= now) {
        detailRequests.set(entry.id, now + 7_000);
        nextRequestAt = now + 250;
        host.postMessage('animation ' + entry.id);
      }
      if (reducedMotion.matches || entry.playing || entry.loading || entry.nextAt > now ||
          (!entry.details && entry.detailsAt <= now)) continue;
      if (entry.player) playLoaded(entry);
      else if (!entry.details?.asset || !window.lottie || entry.assetRetryAt > now) playFallback(entry);
      else if (downloads < 2) void loadPlayer(entry);
    }
  }

  reducedMotion.addEventListener('change', () => { if (reducedMotion.matches) visible.forEach(releasePlayer); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) visible.forEach(releasePlayer); });
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (!link || !host) return;
    event.preventDefault();
    host.postMessage('open ' + link.href);
  });
  pin.addEventListener('click', () => host?.postMessage('pin'));

  function receive({ data: message }) {
    if (message.type === 'feed') {
      serverOffset = message.offset || 0;
      lastFeed = message.updated || Date.now();
      const restored = dot.dataset.state !== 'live';
      if (message.gifts) render(message.gifts);
      dot.dataset.state = 'live';
      setText(status, entries.size + ' в ленте · До 0,15 TON');
      setText(clock, timeFormat.format(message.updated));
      if (restored) displayCountdown();
    } else if (message.type === 'returns') {
      renderReturns(message);
    } else if (message.type === 'benchmarks') {
      benchmarks = new Map(message.items);
      entries.forEach(markDeal);
      returnRows.forEach(markDeal);
      filterDeals();
    } else if (message.type === 'offline') {
      dot.dataset.state = 'offline';
      setText(status, message.rateLimited ? 'MarketApp ограничил частоту · Повторим позже' : 'Связь с MarketApp прервалась · Повторяем');
      displayCountdown();
      if (!entries.size) setText(empty, 'Ожидаю ответа MarketApp…');
    } else if (message.type === 'animation') {
      detailRequests.delete(message.id);
      const entry = entries.get(message.id);
      if (!entry) return;
      if (message.retry) {
        entry.detailsAt = performance.now() + 30_000;
      } else {
        entry.details = message;
        if (/^[a-z0-9]+-\d+$/i.test(message.slug)) {
          entry.telegram.href = 'https://t.me/nft/' + message.slug;
          entry.telegram.setAttribute('aria-label', entry.name.textContent + ' в Telegram');
          entry.telegram.hidden = false;
        }
      }
    } else if (message.type === 'pin') {
      pin.setAttribute('aria-pressed', String(message.active));
    } else if (message.type === 'startup-error') {
      dot.dataset.state = 'offline';
      setText(status, 'Ошибка запуска');
      returns.hidden = true;
      setText(empty, message.detail);
    }
  }
  if (host) {
    host.addEventListener('message', receive);
    host.postMessage('ready');
    setInterval(tick, 100);
    setInterval(displayCountdown, 1000);
  }
})();
