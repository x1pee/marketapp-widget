(() => {
  if (window.marketWidgetFeed) return;
  const market = new URL('/rent/?tab=market&sort_by=recently_touch&subtab=gifts&view=grid&attrs=Backdrop~Black&max_price=0.15', location.origin);
  const limitNano = 150_000_000;
  const post = message => window.chrome.webview.postMessage(message);
  const imageHosts = new Set(['i2.anton.market', 'i.anton.market', 'marketapp.org']);
  const marketMedia = url => {
    if (!url) return '';
    try {
      const parsed = new URL(url, market);
      return parsed.protocol === 'https:' && imageHosts.has(parsed.hostname) ? parsed.href : '';
    } catch { return ''; }
  };
  let polling = false;
  let previousHtml;
  let previous = '';
  let latestFeed;
  let outage;
  let nextAttempt = 0;
  let failures = 0;
  let attempts = 0;
  const giftDetails = new Map();
  const fetchingDetails = new Set();
  const benchmarks = createBenchmarks();
  const returns = createReturnSchedule();

  function parse(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const elements = template.content.querySelectorAll('.tm-grid-item');
    const gifts = new Map();
    for (const card of elements) {
      const data = card.querySelector('[data-cart-type="for_rent"][data-nft-address]')?.dataset;
      const link = card.querySelector('a.tm-grid-item-link');
      if (!data || !link || !/^[A-Za-z0-9_-]{48}$/.test(data.nftAddress)) continue;
      const values = card.querySelectorAll('.tm-grid-item-values .tm-grid-item-value');
      const nanos = Number(data.pricePerDayNano || Math.round(Number(data.pricePerDay) * 1e9));
      const days = Number(data.minDays);
      const minimum = values[1]?.textContent.trim() || '';
      if (!Number.isSafeInteger(nanos) || nanos <= 0 || !Number.isSafeInteger(days) || days < 1 ||
          nanos * days > limitNano || !minimum || !(Number(minimum) >= 0 && Number(minimum) <= .15)) continue;
      gifts.set(data.nftAddress, {
        id: data.nftAddress,
        name: data.nftName,
        image: marketMedia(data.nftImage),
        day: (nanos / 1e9).toFixed(9).replace(/0+$/, ''),
        minDays: data.minDays,
        maxDays: data.maxDays
      });
    }
    if (elements.length && !template.content.querySelector('[data-cart-type="for_rent"][data-nft-address]')) throw new Error('schema');
    return [...gifts.values()];
  }

  async function poll() {
    if (polling || Date.now() < nextAttempt) return;
    polling = true;
    const started = Date.now();
    const sequence = ++attempts;
    let updates;
    try {
      const url = new URL(market);
      url.searchParams.set('page', '1');
      const response = await fetch(url, {
        cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) {
        const retryAfter = response.headers.get('Retry-After');
        let delay = Number(retryAfter) * 1000;
        if (retryAfter && !Number.isFinite(delay)) delay = Date.parse(retryAfter) - Date.now();
        if (response.status === 429) nextAttempt = Date.now() + Math.max(10000, delay || 0);
        throw new Error(String(response.status));
      }
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('html');
      const page = await response.json();
      if (typeof page.h !== 'string' || page.auth_required) throw new Error('schema');
      const serverTime = Date.parse(response.headers.get('Date'));
      const skew = serverTime + 500 - (started + Date.now()) / 2;
      const offset = Number.isFinite(skew) && Math.abs(skew) > 1200 ? Math.round(skew / 1000) * 1000 : 0;
      if (page.h !== previousHtml) {
        const gifts = parse(page.h);
        const signature = JSON.stringify(gifts);
        if (signature !== previous) updates = gifts;
        previous = signature;
        previousHtml = page.h;
      }
      const event = { type: 'feed', updated: Date.now(), duration: Date.now() - started, sequence, gifts: updates, offset };
      latestFeed = { ...event, gifts: updates || latestFeed?.gifts };
      outage = null;
      post(event);
      failures = 0;
    } catch (error) {
      const delay = Math.min(30000, 1000 * 2 ** Math.min(++failures, 5));
      nextAttempt = Math.max(nextAttempt, Date.now() + delay);
      outage = { type: 'offline', nextAttempt, rateLimited: error.message === '429' };
      post(outage);
    } finally { polling = false; }
    if (!outage) returns.update(updates, latestFeed.offset);
  }

  function replay() {
    if (latestFeed) post(latestFeed);
    if (outage) post(outage);
    benchmarks.publish(true);
    returns.publish(true);
  }

  // MarketApp reports the collection floor and several different trait prices.
  // Only the Black backdrop value belongs in this comparison.
  function createBenchmarks() {
    const groups = new Map();
    const day = 86_400_000;
    const keyOf = name => name?.replace(/\s*#\s*[\d ,]+$/, '').trim().toLowerCase();
    const number = node => Number(node?.textContent.replace(/[,\s]/g, ''));
    let lastSent = '';
    function group(key) {
      if (!groups.has(key)) groups.set(key, { samples: [] });
      return groups.get(key);
    }

    function history(row, id, at, days, time) {
      if (at < time - 7 * day || at > time + 60_000) return;
      const key = keyOf(row.cells[1]?.querySelector('.tm-value')?.textContent);
      if (!key) return;
      const item = group(key);
      if (!item.floor || time - item.checked >= 300_000) {
        const tip = row.querySelector('[data-bs-title]')?.dataset.bsTitle;
        if (tip) {
          const template = document.createElement('template');
          template.innerHTML = tip;
          const attr = [...template.content.querySelectorAll('dl')].find(dl =>
            dl.querySelector('dt')?.textContent.trim() === 'Backdrop' &&
            dl.querySelector('dd span')?.firstChild?.textContent.trim() === 'Black');
          const floor = number(attr?.querySelector('.icon-ton'));
          if (Number.isFinite(floor) && floor > 0) Object.assign(item, { floor, checked: time });
        }
      }
      const rate = number(row.cells[2]?.querySelector('.icon-ton')) / days;
      if (!(rate > 0 && Number.isFinite(rate))) return;
      const samples = item.samples;
      if (samples.length >= 25 && at <= samples.at(-1)[1]) return;
      const existing = samples.findIndex(sample => sample[0] === id);
      if (existing >= 0) {
        if (samples[existing][1] >= at) return;
        samples.splice(existing, 1);
      }
      samples.push([id, at, rate]);
      samples.sort((a, b) => b[1] - a[1]);
      if (samples.length > 25) samples.pop();
    }

    function detail(name, backdrop) {
      const key = keyOf(name);
      if (!key || backdrop?.textContent.trim() !== 'Black') return;
      const floor = number(backdrop.closest('.attribute-item')?.querySelector('.icon-ton'));
      if (!Number.isFinite(floor) || floor <= 0) return;
      const item = group(key);
      const changed = floor !== item.floor;
      Object.assign(item, { floor, checked: Date.now() });
      if (changed) publish();
    }

    function publish(force = false) {
      const time = Date.now();
      const items = [];
      for (const [key, item] of groups) {
        item.samples = item.samples.filter(s => s[1] >= time - 7 * day);
        if (!item.floor || item.checked < time - day) continue;
        const rates = item.samples.map(s => s[2]).sort((a, b) => a - b);
        const mid = Math.floor(rates.length / 2);
        const median = rates.length < 5 ? null :
          (rates[mid] + rates[Math.floor((rates.length - 1) / 2)]) / 2;
        items.push([key, { floor: item.floor, median }]);
      }
      const signature = JSON.stringify(items);
      if (force || signature !== lastSent) post({ type: 'benchmarks', items });
      lastSent = signature;
    }

    function restore(rows) {
      for (const [key, item] of rows) {
        if (typeof key === 'string' && Array.isArray(item?.samples) && Number.isFinite(item.checked) &&
            Number.isFinite(item.floor) && item.floor > 0 && item.checked > Date.now() - day) {
          item.samples = item.samples.filter(s => Array.isArray(s) && Number.isFinite(s[1]) && Number.isFinite(s[2])).slice(0, 25);
          groups.set(key, item);
        }
      }
    }
    return { history, detail, publish, restore, snapshot: () => [...groups] };
  }

  function createReturnSchedule() {
    const historyUrl = new URL('/rent/?tab=history&subtab=gifts&attrs=Backdrop~Black', location.origin);
    const cacheKey = 'blackRentSchedule.v1';
    const day = 86_400_000;
    const maxRows = 12;
    const candidates = new Map();
    const verified = new Map();
    let available = new Map();
    let offset = 0;
    const now = () => Date.now() + offset;
    let cursor = '';
    let oldest = 0;
    let newest = 0;
    let nextHistory = 0;
    let nextOlder = 0;
    let nextDetail = 0;
    let blockedUntil = 0;
    let historyBusy = false;
    let detailBusy = false;
    let historyError = false;
    let pages = 0;
    let lastSent = '';
    const initialCheckUntil = performance.now() + 12_000;

    // History is a discovery index. Only the current NFT page can confirm a return time.
    try {
      const cache = JSON.parse(localStorage.getItem(cacheKey));
      if (cache && now() - cache.saved < day) {
        for (const [id, at, end] of cache.events) {
          if (/^[A-Za-z0-9_-]{48}$/.test(id) && Number.isFinite(at) && Number.isFinite(end) && end > now() - 120_000)
            candidates.set(id, { id, at, end, checkAt: 0 });
        }
        if (Array.isArray(cache.benchmarks)) {
          benchmarks.restore(cache.benchmarks);
          oldest = cache.oldest;
          newest = cache.newest;
          cursor = cache.cursor || '';
        }
      }
    } catch { /* Rebuild from public history if storage is unavailable. */ }

    function save() {
      const events = [];
      for (const [id, row] of candidates) {
        if (row.end < now() - 120_000 && !verified.has(id)) candidates.delete(id);
        else events.push([id, row.at, row.end]);
      }
      try { localStorage.setItem(cacheKey, JSON.stringify({ saved: now(), events, oldest, newest, cursor,
        benchmarks: benchmarks.snapshot() })); }
      catch { /* A full cache must not stop live updates. */ }
    }

    function publish(force = false) {
      const list = [...verified.values()].sort((a, b) => a.end - b.end).slice(0, maxRows);
      // Older cached history still needs individual listing checks before the first result.
      const checkingCache = !list.length && candidates.size > 0 && performance.now() < initialCheckUntil;
      const scanning = !oldest || (!!cursor && oldest > now() - 2 * day) || checkingCache;
      const state = { type: 'returns', list, historyError, scanning };
      const signature = JSON.stringify(state);
      if (!force && signature === lastSent) return;
      lastSent = signature;
      post(state);
    }

    async function request(url) {
      const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json' } });
      if (response.status === 429) {
        const retry = response.headers.get('Retry-After');
        const ms = Number(retry) * 1000 || Date.parse(retry) - Date.now();
        blockedUntil = now() + Math.max(60_000, ms || 0);
        nextAttempt = Date.now() + Math.max(60_000, ms || 0);
        outage = { type: 'offline', rateLimited: true, nextAttempt };
        post(outage);
      }
      if (!response.ok) throw new Error('market');
      return response;
    }

    function readHistory(html) {
      const template = document.createElement('template');
      template.innerHTML = html;
      const events = [];
      for (const row of template.content.querySelectorAll('tr.table-row-thumbed')) {
        const id = row.querySelector('a[href^="/nft/"]')?.getAttribute('href').split('/')[2];
        const at = Number(row.querySelector('time[timestamp]')?.getAttribute('timestamp')) * 1000;
        const days = Number(row.cells[3]?.textContent.match(/\d+/)?.[0]);
        if (!/^[A-Za-z0-9_-]{48}$/.test(id) || !at || !days || days > 365) continue;
        benchmarks.history(row, id, at, days, now());
        events.push({ id, at, end: at + days * day, checkAt: 0 });
      }
      if (!events.length && html.trim()) throw new Error('history');
      return events;
    }

    async function scan(older) {
      historyBusy = true;
      const url = new URL(historyUrl);
      if (older) url.searchParams.set('cursor', cursor);
      else url.searchParams.set('page', '1');
      try {
        const page = await (await request(url)).json();
        if (page.auth_required || typeof page.h !== 'string') throw new Error('history');
        const events = readHistory(page.h);
        benchmarks.publish();
        for (const event of events) {
          const known = candidates.get(event.id);
          if (known && known.at >= event.at) continue;
          if (event.end < now() - 120_000 && !verified.has(event.id)) continue;
          candidates.set(event.id, event);
        }
        const first = events[0]?.at;
        const last = events.at(-1)?.at;
        if (!older) nextHistory = now() + 60_000;
        // After a longer absence, walk back from the new first page to cover the gap.
        if (older || !oldest || (last && last > newest)) {
          oldest = last || now() - 30 * day;
          cursor = page.has_more && page.next_cursor && page.next_cursor !== cursor ? page.next_cursor : '';
          nextOlder = now() + (oldest > now() - 2 * day ? 800 : oldest > now() - 7 * day ? 3000 : 10_000);
        }
        if (!older && first) newest = first;
        historyError = false;
        if (++pages % 8 === 0 || !older || !cursor) save();
      } catch {
        historyError = true;
        nextHistory = nextOlder = now() + 60_000;
      } finally {
        historyBusy = false;
        publish();
      }
    }

    function readRental(html, id) {
      const template = document.createElement('template');
      template.innerHTML = html;
      const page = template.content;
      const info = page.querySelector('.mp-nft-single-info');
      if (!info) throw new Error('rental');
      const table = info.querySelector('table:has(tfoot .bi-recycle)');
      const backdrop = page.querySelector('.attribute-item a[href*="Backdrop~Black"], .attribute-item a[href*="Backdrop%7EBlack"]');
      if (!table || backdrop?.textContent.trim() !== 'Black') return null;
      const end = Number(info.querySelector('#countdown time[timestamp]')?.getAttribute('timestamp')) * 1000;
      const price = Number(table.querySelector('tbody .icon-ton')?.textContent.trim());
      const minDays = Number(table.querySelector('tbody td:nth-child(2)')?.textContent.match(/\d+/)?.[0]);
      const nano = Math.round(price * 1e9);
      if (!end || !info.querySelector('.tm-section-header-status.tm-status-unavail') ||
          !minDays || !(nano > 0) || nano * minDays > limitNano) return null;
      const name = info.querySelector('h2 [data-copy]')?.dataset.copy || page.querySelector('title')?.textContent.trim();
      const image = marketMedia(page.querySelector('meta[property="og:image"]')?.content);
      if (!name || !image) return null;
      benchmarks.detail(name, backdrop);
      return { id, name, image, price, end, asset: animationUrl(html) };
    }

    async function verify(row) {
      detailBusy = true;
      const { id } = row;
      try {
        const response = await request('/nft/' + id + '/?to=rent');
        const rental = readRental(await response.text(), id);
        if (candidates.get(id) !== row || available.has(id)) return;
        // The countdown may disappear before the listing reaches the live feed.
        const previousRental = verified.get(id);
        if (!rental && previousRental && previousRental.end <= now() && previousRental.end > now() - 120_000) {
          previousRental.stale = false;
          row.checkAt = now() + 15_000;
          return;
        }
        if (!rental || rental.end <= now() - 120_000 || (!previousRental && rental.end <= now())) {
          candidates.delete(id);
          verified.delete(id);
          return;
        }
        row.end = rental.end;
        verified.set(id, rental);
        const remaining = row.end - now();
        row.checkAt = now() + (remaining <= 15_000 ? 5000 : remaining <= 60_000 ? 10_000 :
          Math.min(300_000, remaining - 55_000));
      } catch {
        row.checkAt = now() + 30_000;
        if (verified.has(id)) verified.get(id).stale = true;
      } finally {
        detailBusy = false;
        publish();
      }
    }

    function update(gifts, serverOffset) {
      offset = serverOffset;
      const time = now();
      if (gifts) available = new Map(gifts.map(gift => [gift.id, gift.day]));
      for (const [id, rental] of verified) {
        if (available.has(id)) {
          rental.price = Number(available.get(id));
          rental.liveSince ||= time;
          if (time - rental.liveSince < 120_000) continue;
        } else if (!rental.liveSince && rental.end > time - 120_000) continue;
        verified.delete(id);
        candidates.delete(id);
      }
      publish();
      if (blockedUntil > time) return;
      if (!historyBusy) {
        if (time >= nextHistory) void scan(false);
        else if (cursor && time >= nextOlder && oldest > time - 30 * day) void scan(true);
      }
      if (detailBusy || time < nextDetail) return;
      const shown = [...verified.values()].sort((a, b) => a.end - b.end);
      const pending = shown.slice(0, maxRows).map(rental => candidates.get(rental.id))
        .find(row => row && row.checkAt <= time && !available.has(row.id));
      let candidate = pending;
      if (!candidate) {
        let before = shown[maxRows - 1]?.end || time + (oldest > time - day ? 3 * 3_600_000 : day);
        for (const row of candidates.values()) {
          if (row.end >= before || row.end < time - 120_000 || row.checkAt > time ||
              verified.has(row.id) || available.has(row.id)) continue;
          before = row.end;
          candidate = row;
        }
      }
      nextDetail = time + (candidate ? 800 : 2000);
      if (candidate) void verify(candidate);
    }

    return { update, publish };
  }

  function animationUrl(html) {
    const match = html.match(/lottie\.loadAnimation\(\{\s*container:\s*container,[\s\S]{1,500}?\bpath:\s*"([^"]+)"/);
    return match ? marketMedia(match[1]) : '';
  }

  async function animation(id) {
    if (!/^[A-Za-z0-9_-]{48}$/.test(id) || fetchingDetails.has(id)) return;
    if (giftDetails.has(id)) {
      post(giftDetails.get(id));
      return;
    }
    fetchingDetails.add(id);
    try {
      const response = await fetch('/nft/' + id + '/?to=rent', {
        signal: AbortSignal.timeout(5500)
      });
      if (!response.ok) throw new Error('gift');
      const html = await response.text();
      const page = document.createElement('template');
      page.innerHTML = html;
      benchmarks.detail(page.content.querySelector('.mp-nft-single-info h2 [data-copy]')?.dataset.copy,
        page.content.querySelector('.attribute-item a[href*="Backdrop~Black"], .attribute-item a[href*="Backdrop%7EBlack"]'));
      const slug = html.match(/href="https:\/\/t\.me\/nft\/([a-z0-9]+-\d+)"/i)?.[1];
      if (!slug) throw new Error('slug');
      const gift = { type: 'animation', id, slug, asset: animationUrl(html) };
      if (giftDetails.size >= 150) giftDetails.delete(giftDetails.keys().next().value);
      giftDetails.set(id, gift);
      post(gift);
    } catch { post({ type: 'animation', id, retry: true }); }
    finally { fetchingDetails.delete(id); }
  }

  window.marketWidgetFeed = { poll, animation, replay };
})();
