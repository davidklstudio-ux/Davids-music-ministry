'use strict';

const find = selector => document.querySelector(selector);
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const selectedPacks = new Set();

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function externalLink(url, text, className = 'text-link') {
  const link = element('a', text, className);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function whatsappLink(message) {
  const url = new URL(ministry.whatsapp);
  url.searchParams.set('text', message);
  return url.href;
}

function setupNavigation() {
  const menu = find('#menuButton');
  const navigation = find('#navigation');
  const links = [...navigation.querySelectorAll('a')];

  function toggleMenu(open) {
    menu.setAttribute('aria-expanded', String(open));
    navigation.classList.toggle('open', open);
  }

  function markCurrent() {
    const hash = location.hash || '#top';
    const aliases = { '#cart': '#premium', '#testimonials': '#contact' };
    for (const link of links) {
      if (link.hash === (aliases[hash] || hash)) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  }

  menu.addEventListener('click', () => toggleMenu(menu.getAttribute('aria-expanded') !== 'true'));
  navigation.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link || getComputedStyle(menu).display === 'none') return;
    const destination = document.getElementById(link.hash.slice(1));
    if (destination) {
      destination.tabIndex = -1;
      destination.focus({ preventScroll: true });
    }
    toggleMenu(false);
  });
  document.addEventListener('click', event => {
    if (!navigation.contains(event.target) && !menu.contains(event.target)) toggleMenu(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
      toggleMenu(false);
      menu.focus();
    }
  });
  window.addEventListener('hashchange', markCurrent);
  markCurrent();
}

function downloadLink(value) {
  if (!value || value === '#') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    if (url.hostname === 'drive.google.com') {
      const id = url.pathname.match(/^\/file\/d\/([\w-]+)/)?.[1] || url.searchParams.get('id');
      if (id) return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`;
    }
    return url.href;
  } catch {
    return null;
  }
}

function resourceTitle(collection, video) {
  if (collection.id === 'casio' && video.videoId === 'l29uUvn0qos') return 'Casio 715 Styles Mega Pack';
  return video.title.split(/\s+\|/)[0].trim() || video.title;
}

function renderResource(collection, video) {
  const item = element('li', '', 'resource-item');
  const title = resourceTitle(collection, video);
  const videoUrl = new URL('https://www.youtube.com/watch');
  videoUrl.searchParams.set('v', video.videoId);
  const actions = element('div', '', 'resource-actions');
  const demo = externalLink(videoUrl, 'Watch demo');
  demo.setAttribute('aria-label', `Watch demo for ${title}`);
  actions.append(demo);
  const download = downloadLink(video.downloadUrl);
  if (download) {
    const link = externalLink(download, 'Download');
    link.setAttribute('aria-label', `Download ${title}`);
    actions.append(link);
  } else {
    actions.append(element('span', 'Demo only', 'meta'));
  }
  item.append(element('strong', title), actions);
  return item;
}

function renderCollection(collection, playlist, videos, open) {
  const details = element('details', '', 'collection');
  details.dataset.collection = collection.id;
  details.open = open;
  const summary = element('summary');
  const heading = element('span');
  heading.append(element('span', collection.title, 'collection-title'), element('span', collection.detail, 'meta'));
  const count = videos.length ? `${videos.length} ${videos.length === 1 ? 'resource' : 'resources'}` : 'Ask for files';
  summary.append(heading, element('span', count, 'collection-count'));

  const body = element('div', '', 'collection-body');
  const info = element('div', '', 'collection-info');
  info.append(element('p', collection.compatibility));
  if (playlist?.playlistId) {
    info.append(externalLink(`https://www.youtube.com/playlist?list=${encodeURIComponent(playlist.playlistId)}`, 'Watch playlist'));
  }
  body.append(info);
  if (videos.length) {
    const list = element('ul', '', 'resource-list');
    list.append(...videos.map(video => renderResource(collection, video)));
    body.append(list);
  } else {
    const message = element('p', 'Korg download links are currently unavailable. ', 'collection-empty');
    const supportLink = element('a', 'Ask about Korg styles', 'text-link');
    supportLink.href = '#support';
    supportLink.addEventListener('click', () => {
      const form = find('#supportForm');
      if (!form.elements.type.value) form.elements.type.value = 'Download or compatibility question';
      if (!form.elements.model.value) form.elements.model.placeholder = 'e.g. Korg Pa700';
    });
    message.append(supportLink);
    body.append(message);
  }
  details.append(summary, body);
  return details;
}

async function setupCatalog() {
  const initialHash = location.hash;
  const catalog = find('#catalog');
  const search = find('#resourceSearch');
  const models = find('#modelFilter');
  const collectionFilter = find('#collectionFilter');
  const status = find('#catalogStatus');
  let playlists;
  try {
    const response = await fetch('/assets/youtube-playlists.json');
    if (!response.ok) throw new Error('Catalog request failed');
    playlists = await response.json();
  } catch {
    status.textContent = 'The resource library could not load. ';
    status.append(externalLink(ministry.socials[0].url, 'Find demos on YouTube'));
    return;
  }
  const byName = new Map(playlists.map(playlist => [playlist.category, playlist]));
  for (const [value, label] of Object.entries(ministry.models)) models.append(new Option(label, value));
  for (const collection of ministry.collections) collectionFilter.append(new Option(collection.title, collection.id));

  function update() {
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const filterActive = Boolean(terms.length || models.value || collectionFilter.value);
    const previous = new Set([...catalog.querySelectorAll('details[open]')].map(item => item.dataset.collection));
    const groups = [];
    let count = 0;
    let downloads = 0;
    for (const collection of ministry.collections) {
      if (models.value && !collection.models.includes(models.value)) continue;
      if (collectionFilter.value && collectionFilter.value !== collection.id) continue;
      const playlist = byName.get(collection.name);
      const heading = `${collection.title} ${collection.detail} ${collection.compatibility}`.toLowerCase();
      const videos = (playlist?.videos || []).filter(video =>
        terms.every(term => `${heading} ${video.title} ${resourceTitle(collection, video)}`.toLowerCase().includes(term))
      );
      if (terms.length && !videos.length && !terms.every(term => heading.includes(term))) continue;
      count += videos.length;
      downloads += videos.filter(video => downloadLink(video.downloadUrl)).length;
      groups.push(renderCollection(collection, playlist, videos, filterActive || previous.has(collection.id)));
    }

    catalog.replaceChildren(...groups);
    if (!groups.length) {
      status.textContent = 'No matching resources. Try another name or clear the filters.';
    } else if (!count) {
      status.textContent = 'No downloadable files in this collection yet.';
    } else {
      status.textContent = `${count} ${count === 1 ? 'resource' : 'resources'} · ${downloads} with download links`;
    }
  }

  search.addEventListener('input', update);
  models.addEventListener('change', update);
  collectionFilter.addEventListener('change', update);
  find('#clearFilters').addEventListener('click', () => {
    search.value = '';
    models.value = '';
    collectionFilter.value = '';
    catalog.replaceChildren();
    update();
    search.focus();
  });
  update();
  if (['#music-tools', '#install-app'].includes(initialHash) && location.hash === initialHash) {
    document.getElementById(initialHash.slice(1))?.scrollIntoView({ block: 'start' });
  }
}

function renderPack(pack) {
  const card = element('article', '', 'pack');
  const watch = externalLink(pack.demo, '', '');
  watch.setAttribute('aria-label', `Watch the ${pack.name} demo`);
  const image = element('img');
  image.src = `/assets/pack-${pack.videoId}.webp`;
  image.alt = '';
  image.width = 480;
  image.height = 270;
  image.loading = 'lazy';
  watch.append(image);

  const body = element('div', '', 'pack-body');
  const actions = element('div', '', 'button-row');
  const demo = externalLink(pack.demo, 'Demo');
  demo.setAttribute('aria-label', `Play demo for ${pack.name}`);
  const add = element('button', 'Add to cart', 'button');
  add.id = `add-${pack.id}`;
  add.type = 'button';
  add.dataset.pack = pack.id;
  add.setAttribute('aria-pressed', 'false');
  add.setAttribute('aria-label', `Add ${pack.name} to cart`);
  actions.append(demo, add);
  body.append(element('h3', pack.name), element('p', pack.summary), element('p', money.format(pack.price), 'price'), actions);
  card.append(watch, body);
  return card;
}

function cartRow(pack, removable) {
  const row = element('li', '', 'cart-row');
  row.append(element('span', pack.name), element('strong', money.format(pack.price)));
  if (removable) {
    const remove = element('button', 'Remove');
    remove.type = 'button';
    remove.dataset.remove = pack.id;
    remove.setAttribute('aria-label', `Remove ${pack.name} from cart`);
    row.append(remove);
  }
  return row;
}

function setupCart() {
  const grid = find('#packGrid');
  const items = find('#cartItems');
  const dialog = find('#orderDialog');
  const checkout = find('#checkoutButton');
  const form = find('#orderForm');
  const currentPacks = () => ministry.packs.filter(pack => selectedPacks.has(pack.id));
  const totalOf = packs => packs.reduce((total, pack) => total + pack.price, 0);
  grid.append(...ministry.packs.map(renderPack));

  function update() {
    const packs = currentPacks();
    const total = money.format(totalOf(packs));
    find('#cartEmpty').hidden = packs.length > 0;
    items.replaceChildren(...packs.map(pack => cartRow(pack, true)));
    find('#orderItems').replaceChildren(...packs.map(pack => cartRow(pack, false)));
    find('#cartTotal').textContent = total;
    find('#orderTotal').textContent = total;
    const count = find('#cartCount');
    count.textContent = packs.length;
    count.hidden = packs.length === 0;
    checkout.disabled = packs.length === 0;
    form.elements.paid.checked = false;
    for (const pack of ministry.packs) {
      const button = document.getElementById(`add-${pack.id}`);
      const inCart = selectedPacks.has(pack.id);
      button.setAttribute('aria-pressed', String(inCart));
      button.setAttribute('aria-label', inCart ? `Remove ${pack.name} from cart` : `Add ${pack.name} to cart`);
      button.textContent = inCart ? 'Added · remove' : 'Add to cart';
    }
  }

  grid.addEventListener('click', event => {
    const button = event.target.closest('[data-pack]');
    if (!button) return;
    const id = button.dataset.pack;
    if (selectedPacks.has(id)) selectedPacks.delete(id);
    else selectedPacks.add(id);
    update();
  });
  items.addEventListener('click', event => {
    const button = event.target.closest('[data-remove]');
    if (!button) return;
    selectedPacks.delete(button.dataset.remove);
    update();
    document.getElementById(`add-${button.dataset.remove}`).focus();
  });
  checkout.addEventListener('click', () => dialog.showModal());
  find('#closeOrder').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target === dialog) {
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const packs = currentPacks();
    if (!packs.length) return;
    const values = new FormData(form);
    const details = [
      'Hello Karthick David, I would like to order these premium packs.',
      ...packs.map(pack => `• ${pack.name} (${money.format(pack.price)})`),
      `Total paid: ${money.format(totalOf(packs))}. Please verify the payment before delivery.`,
      `Name: ${values.get('name').trim()}`,
      `WhatsApp: ${values.get('phone').trim()}`,
      `Keyboard model: ${values.get('model').trim()}`,
    ];
    for (const [key, label] of [['place', 'City'], ['church', 'Church']]) {
      const value = values.get(key).trim();
      if (value) details.push(`${label}: ${value}`);
    }
    details.push('I will attach my payment receipt and Yamaha Instrument Info file (.n27) in this chat.');
    window.open(whatsappLink(details.join('\n')), '_blank', 'noopener,noreferrer');
  });
  update();
}

function setupContact() {
  const support = find('#supportForm');
  support.addEventListener('submit', event => {
    event.preventDefault();
    const details = new FormData(support);
    const fields = [
      ['name', 'Name'],
      ['model', 'Keyboard'],
      ['type', 'Request'],
      ['details', 'Details']
    ].map(([field, label]) => `${label}: ${details.get(field).trim()}`);
    const text = ['Hello Karthick David, I would like help from David’s Music Ministry.', ...fields].join('\n');
    window.open(whatsappLink(text), '_blank', 'noopener,noreferrer');
  });

  const socials = find('#socialLinks');
  for (const profile of ministry.socials) {
    const item = element('li');
    item.append(externalLink(profile.url, profile.name, ''));
    socials.append(item);
  }
}

function setupReviews() {
  const grid = find('#reviewGrid');
  const cards = ministry.reviews.map(review => {
    const card = element('figure', '', 'review');
    const quote = element('blockquote', `“${review.quote}”`);
    const caption = element('figcaption');
    const videoUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(review.videoId)}`;
    caption.append(externalLink(videoUrl, review.author), element('span', ` · ${review.videoTitle}`, 'meta'));
    card.append(quote, caption);
    return card;
  });
  grid.append(...cards.slice(0, 3));
  if (cards.length > 3) {
    const more = element('button', 'Show more comments', 'button secondary');
    more.type = 'button';
    more.addEventListener('click', () => {
      grid.append(...cards.slice(3));
      cards[3].querySelector('a').focus();
      more.remove();
    });
    grid.after(more);
  }
}

setupNavigation();
setupCatalog();
setupCart();
setupContact();
setupReviews();
