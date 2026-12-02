// Local storage key for the yearbook project (shared by App + Editor)
export const STORAGE_KEY = 'iskoEvkonyv_bookData';

/** Normalize image entries from both old (string) and new (object) saves. */
export function normalizeEventImages(images = []) {
  return (Array.isArray(images) ? images : [])
    .map(image => {
      const obj = typeof image === 'string' ? { url: image, enabled: true } : { enabled: true, ...image };
      // Drive képeknél mindig proxy URL-t használunk (nincs CORS probléma)
      if (obj.driveId) {
        const proxyUrl = `/api/img?id=${obj.driveId}`;
        obj.url = proxyUrl;
        obj.thumbnail = proxyUrl;
      }
      return obj;
    })
    .filter(image => Boolean(image.url));
}

export function getVisibleEventImages(event) {
  const images = normalizeEventImages(event?.images).filter(image => image.enabled !== false);
  const count = Number(event?.imageCount) || images.length;
  return images.slice(0, Math.max(1, Math.min(count, 6)));
}

// A Facebook export can occasionally be decoded as Latin-1 before it reaches
// the app (e.g. "KÃ¶zÃ©piskola"). Repair only the characteristic mojibake
// sequences and leave correctly encoded Hungarian text untouched.
export function repairMojibake(value) {
  if (typeof value !== 'string' || !/[ÃÂâð]/.test(value)) return value;
  try {
    const bytes = Uint8Array.from(value, character => character.charCodeAt(0) & 0xff);
    const repaired = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return repaired.includes('�') ? value : repaired;
  } catch {
    return value;
  }
}

export function repairBookData(value) {
  if (Array.isArray(value)) return value.map(repairBookData);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, repairBookData(item)]));
  }
  return repairMojibake(value);
}

// ── Event page helpers (shared by Editor / BookPreview / PrintBook) ─────────

// Facebook export filler lines ("Szent Mihály megosztott egy bejegyzést.",
// "X új fényképet töltött fel.") and broken emoji placeholders (■) look bad
// in the yearbook — strip them for display.
const FILLER_LINE_PATTERNS = [
  /megosztott egy bejegyzést\.?\s*$/i,
  /megosztott egy posztot\.?\s*$/i,
  /új fényképet töltött fel\.?\s*$/i,
  /új képet töltött fel\.?\s*$/i,
  /fényképeket töltött fel\.?\s*$/i,
  /új bejegyzést írt\.?\s*$/i,
  /eseményt hozott létre\.?\s*$/i,
];

export function cleanEventText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[■□▪▫▬◆◇]+/g, '') // broken emoji placeholders from FB export
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !FILLER_LINE_PATTERNS.some(pattern => pattern.test(line)))
    .join('\n');
}

// First meaningful line of an event text acts as its title, the rest as body.
export function splitEventTitle(text) {
  const t = cleanEventText(text);
  const lines = t.split('\n');
  if (lines.length === 0) return { title: '', body: '' };
  return { title: lines[0], body: lines.slice(1).join('\n') };
}

// Cím és törzsszöveg intelligens feloldása:
// Ha az eseménynek explicit event.title értéke van (akár üres string is):
//   - Ha event.title üres string: nincs cím, és a teljes szöveg a törzsben (body) marad (nem olvassa be a posztot címnek!)
//   - Ha event.title nem üres: az lesz a cím, a törzsből levágja a duplikált első sort (ha az megegyezik a címmel)
// Ha nincs explicit event.title: a meglévő splitEventTitle logika fut le.
export function getEventTitleAndBody(event) {
  if (!event) return { title: '', body: '' };
  const rawText = event.text || '';

  if (event.title !== undefined) {
    const title = (event.title || '').trim();
    if (!title) {
      return { title: '', body: rawText };
    }
    const lines = rawText.split('\n');
    if (lines.length > 0 && lines[0].trim().toLowerCase() === title.toLowerCase()) {
      return { title, body: lines.slice(1).join('\n').trim() };
    }
    return { title, body: rawText };
  }

  let { title, body } = splitEventTitle(rawText);
  if (!body && title.length > 80) {
    body = title;
    title = '';
  }
  return { title, body };
}

// Consistent, nice-looking image grid geometry for event pages (1-6 images).
// single=true → the lone photo is shown whole (objectFit: contain), never
// cropped or stretched; grids use cover (crop) which is standard for tiles.
export function getEventImageGrid(count) {
  const n = Math.max(1, Math.min(Number(count) || 1, 6));
  if (n === 1) return { cols: 1, rows: 1, hero: false, single: true };
  if (n === 2) return { cols: 2, rows: 1, hero: false, single: false };
  if (n === 3) return { cols: 2, rows: 2, hero: true, single: false };
  if (n === 4) return { cols: 2, rows: 2, hero: false, single: false };
  return { cols: 3, rows: 2, hero: false, single: false }; // 5-6
}

// Elsőbbségi egységes szövegstílus (sorkizárt, arany betű, átmenetes iniciálé)
export function applyUnifiedTextStyles(events) {
  if (!Array.isArray(events)) return [];
  return events.map(ev => ({
    ...ev,
    textAlign: 'justify',
    textColor: '#b45309',
    color: '#b45309',
    dropCap: ev.dropCap !== undefined ? ev.dropCap : true,
    // NE írjuk felül a felhasználó által beállított iniciálé stílust:
    dropCapStyle: ev.dropCapStyle || 'gradient',
    dropCapColor: ev.dropCapColor || '#b45309',
    dropCapSize: ev.dropCapSize !== undefined ? ev.dropCapSize : 3.2,
    dropCapSpacing: ev.dropCapSpacing !== undefined ? ev.dropCapSpacing : 4,
    dropCapOffsetY: ev.dropCapOffsetY !== undefined ? ev.dropCapOffsetY : 2,
    dropCapFont: ev.dropCapFont || "'Georgia', serif",
    dropCapBg: ev.dropCapBg !== undefined ? ev.dropCapBg : '',
  }));
}

// ── Inline markdown renderelés (**bold**, _italic_), Iniciálé (Drop cap) & Bekezdéskezelés ──
import React from 'react';

export function renderMarkdown(text, options = {}) {
  if (!text) return null;
  const {
    dropCap = true,
    dropCapColor = '#b45309',
    dropCapSize = 3.2,
    dropCapSpacing = 4,
    dropCapOffsetY = 2,
    dropCapStyle = 'gradient',
    dropCapFont = "'Georgia', 'Palatino Linotype', 'Times New Roman', serif",
    dropCapBg = '',
    indent = false,
    paragraphSpacing = true,
  } = (typeof options === 'object' && options !== null ? options : {});

  const parseInline = (line, keyPrefix) => {
    const parts = [];
    let rest = line;
    let key = 0;
    while (rest.length > 0) {
      const boldM = rest.match(/^(.*?)\*\*(.+?)\*\*/s);
      const italicM = rest.match(/^(.*?)_(.+?)_/s);
      const useBold = boldM && (!italicM || boldM[0].length <= italicM[0].length);
      const useItalic = italicM && (!boldM || italicM[0].length < boldM[0].length);
      if (useBold) {
        if (boldM[1]) parts.push(React.createElement('span', { key: `${keyPrefix}_${key++}` }, boldM[1]));
        parts.push(React.createElement('strong', { key: `${keyPrefix}_${key++}` }, boldM[2]));
        rest = rest.slice(boldM[0].length);
      } else if (useItalic) {
        if (italicM[1]) parts.push(React.createElement('span', { key: `${keyPrefix}_${key++}` }, italicM[1]));
        parts.push(React.createElement('em', { key: `${keyPrefix}_${key++}` }, italicM[2]));
        rest = rest.slice(italicM[0].length);
      } else {
        parts.push(React.createElement('span', { key: `${keyPrefix}_${key++}` }, rest));
        rest = '';
      }
    }
    return parts;
  };

  // Ha nincs iniciálé és behúzás se kell, egyszerű vonal-alapú renderelés
  if (!dropCap && !indent && !paragraphSpacing) {
    const lines = text.split('\n');
    return lines.map((line, li) => {
      return React.createElement(React.Fragment, { key: li }, ...parseInline(line, `l_${li}`), li < lines.length - 1 ? '\n' : null);
    });
  }

  // Bekezdés-alapú feldolgozás
  const rawParagraphs = text.includes('\n\n')
    ? text.split(/\n\s*\n/)
    : text.split('\n');
  const paragraphs = rawParagraphs.map(p => p.trim()).filter(Boolean);
  if (paragraphs.length === 0) return null;

  let dropCapUsed = false;

  return paragraphs.map((para, pIdx) => {
    let pContent = [];

    if (dropCap && !dropCapUsed) {
      const match = para.match(/^([„"']?[\p{L}0-9])/u);
      if (match) {
        const initial = match[1];
        const remainder = para.slice(initial.length);
        dropCapUsed = true;

        const sizeEm = Number(dropCapSize) || 3.2;
        const spacingPx = dropCapSpacing !== undefined ? Number(dropCapSpacing) : 4;
        const offsetPx = dropCapOffsetY !== undefined ? Number(dropCapOffsetY) : 2;

        let styleObj = {
          float: 'left',
          fontSize: `${sizeEm}em`,
          lineHeight: dropCapStyle === 'badge' ? '1.15' : '0.78',
          fontFamily: dropCapFont || "'Georgia', 'Palatino Linotype', 'Times New Roman', serif",
          fontWeight: 900,
          marginRight: `${spacingPx}px`,
          marginTop: `${offsetPx}px`,
          padding: '2px 4px 2px 0',
          userSelect: 'none',
        };

        if (dropCapStyle === 'gradient') {
          // Illuminált kézirat stílus – gazdag arany-réz-borostyán gradiens,
          // erős ragyogással és finom árnyékkal
          styleObj = {
            ...styleObj,
            background: 'linear-gradient(135deg, #fff7a1 0%, #fbbf24 25%, #d97706 55%, #92400e 80%, #fbbf24 100%)',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            filter: 'drop-shadow(0 2px 4px rgba(120,53,15,0.45)) drop-shadow(0 0 8px rgba(251,191,36,0.35))',
          };
        } else if (dropCapStyle === 'box') {
          // Díszes arany keret – dupla szegély, belső fény, domború hatás
          styleObj = {
            ...styleObj,
            color: dropCapColor || '#7c2d12',
            border: `2.5px double ${dropCapColor || '#d97706'}`,
            background: dropCapBg || 'linear-gradient(145deg, #fffbeb 0%, #fef3c7 40%, #fde68a 100%)',
            borderRadius: 7,
            padding: '4px 10px 4px 10px',
            lineHeight: 0.9,
            boxShadow: `0 0 0 1px rgba(180,83,9,0.25), 0 4px 12px rgba(120,53,15,0.3), inset 0 1px 3px rgba(255,255,255,0.7), inset 0 -1px 2px rgba(180,83,9,0.15)`,
            textShadow: `0 1px 2px rgba(120,53,15,0.2)`,
          };
        } else if (dropCapStyle === 'badge') {
          // Pecsét/érem stílus – arany gyűrű, belső sugárzó gradiens, fényes felület
          styleObj = {
            ...styleObj,
            color: dropCapColor || '#fff7ed',
            border: '3px solid transparent',
            background: dropCapBg
              ? `${dropCapBg}`
              : 'radial-gradient(circle at 35% 35%, #fde68a 0%, #d97706 45%, #92400e 100%)',
            backgroundClip: 'padding-box',
            borderRadius: '50%',
            width: '1.3em',
            height: '1.3em',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            lineHeight: 1,
            padding: 0,
            boxShadow: `0 0 0 3px #d97706, 0 0 0 5px #fbbf24, 0 0 0 6px #92400e, 0 6px 18px rgba(120,53,15,0.5), inset 0 2px 4px rgba(255,255,255,0.4)`,
            textShadow: '0 1px 3px rgba(0,0,0,0.4)',
          };
        } else if (dropCapStyle === 'shadow') {
          // 3D mély – VÁLTOZATLAN
          styleObj = {
            ...styleObj,
            color: dropCapColor || '#1e1b4b',
            textShadow: '2px 2px 0 #fbbf24, 3px 3px 0 #d97706, 4px 4px 6px rgba(0,0,0,0.15)',
          };
        } else if (dropCapStyle === 'classic') {
          // Klasszikus könyvtípus – éles metszet, vékony belső árnyék, nemes egyszerűség
          styleObj = {
            ...styleObj,
            color: dropCapColor || '#1e293b',
            textShadow: `1px 1px 0 rgba(255,255,255,0.6), -1px -1px 0 rgba(0,0,0,0.12), 0 2px 6px rgba(0,0,0,0.18)`,
            filter: 'drop-shadow(0 1px 1px rgba(0,0,0,0.15))',
          };
        } else {
          // 'gold' – préselt arany, mélységi ragyogás
          styleObj = {
            ...styleObj,
            color: dropCapColor || '#b45309',
            textShadow: `0 1px 0 #fff7a1, 0 -1px 0 #78350f, 1px 0 0 #fde68a, -1px 0 0 #92400e, 0 2px 6px rgba(180,83,9,0.4), 0 0 12px rgba(251,191,36,0.25)`,
          };
        }

        // ── Barokk SVG díszítőelemek stílusonként ───────────────────────
        // Minden stílus 100×100 viewBox-ban, overflow:visible – a betű köré rajzol
        let ornamentEl = null;

        // Közös SVG wrapper factory
        const mkSvg = (key, extraStyle, ...children) =>
          React.createElement('span', {
            key,
            style: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' },
          }, React.createElement('svg', {
            viewBox: '0 0 100 100',
            xmlns: 'http://www.w3.org/2000/svg',
            style: { position: 'absolute', top: '-18px', left: '-18px', width: 'calc(100% + 36px)', height: 'calc(100% + 36px)', overflow: 'visible', ...extraStyle },
          }, ...children));

        // Rózsa: teli virág 5 szirmú
        const rose = (cx, cy, r, color1, color2, key) =>
          React.createElement('g', { key },
            ...[0,72,144,216,288].map((d,i) => {
              const a = (d * Math.PI)/180;
              return React.createElement('ellipse', { key: i,
                cx: cx + Math.cos(a)*r*0.65, cy: cy + Math.sin(a)*r*0.65,
                rx: r*0.5, ry: r*0.85,
                fill: color1, opacity: '0.75',
                transform: `rotate(${d},${cx + Math.cos(a)*r*0.65},${cy + Math.sin(a)*r*0.65})`
              });
            }),
            React.createElement('circle', { cx, cy, r: r*0.4, fill: color2, opacity: '0.9' }),
            React.createElement('circle', { cx, cy, r: r*0.18, fill: '#fff7a1', opacity: '1' }),
          );

        // Göndör barokk inda (köbös Bezier)
        const scroll = (d, stroke, sw, op) =>
          React.createElement('path', { d, stroke, strokeWidth: sw, fill: 'none', strokeLinecap: 'round', opacity: op });

        // Rombusz dísz
        const diamond = (cx, cy, rx, ry, fill, op) =>
          React.createElement('polygon', {
            points: `${cx},${cy-ry} ${cx+rx},${cy} ${cx},${cy+ry} ${cx-rx},${cy}`,
            fill, opacity: op
          });

        // Levél inda
        const leaf = (cx, cy, rx, ry, fill, angle) =>
          React.createElement('ellipse', { cx, cy, rx, ry, fill, opacity: '0.7',
            transform: `rotate(${angle},${cx},${cy})` });

        if (dropCapStyle === 'gradient') {
          // ── ILLUMINÁLT KÉZIRAT: arany+kék barokk indák, piros rombuszok, rózsák ──
          ornamentEl = mkSvg(`orn_${pIdx}`, {},
            // Bal oldali nagy barokk inda felülről le, kék
            scroll('M18,5 C10,15 2,20 8,35 C14,50 2,55 10,70 C15,78 8,88 15,95', '#1d4ed8', '1.8', '0.7'),
            // Kisebb arany inda bal oldal
            scroll('M22,10 C16,18 20,28 14,38 C8,48 16,58 12,70', '#d97706', '1.2', '0.65'),
            // Jobb oldali inda tükrözve, arany
            scroll('M82,5 C90,15 98,20 92,35 C86,50 98,55 90,70 C85,78 92,88 85,95', '#d97706', '1.8', '0.7'),
            scroll('M78,10 C84,18 80,28 86,38 C92,48 84,58 88,70', '#1d4ed8', '1.2', '0.65'),
            // Felső ív arany
            scroll('M25,8 C35,0 65,0 75,8', '#fbbf24', '1.5', '0.8'),
            // Alsó ív
            scroll('M25,92 C35,100 65,100 75,92', '#fbbf24', '1.5', '0.8'),
            // Piros rombuszok (kéziratos stílusdísz)
            diamond(50, 2, 4, 6, '#dc2626', '0.8'),
            diamond(50, 98, 4, 6, '#dc2626', '0.8'),
            diamond(2, 50, 6, 4, '#dc2626', '0.75'),
            diamond(98, 50, 6, 4, '#dc2626', '0.75'),
            // Kis rombuszok az indákon
            diamond(10, 35, 3, 4.5, '#fbbf24', '0.7'),
            diamond(90, 35, 3, 4.5, '#fbbf24', '0.7'),
            diamond(10, 65, 3, 4.5, '#1d4ed8', '0.65'),
            diamond(90, 65, 3, 4.5, '#1d4ed8', '0.65'),
            // Bal felső rózsa arany+piros
            rose(14, 12, 7, '#fbbf24', '#b45309', 'r1'),
            // Jobb felső rózsa
            rose(86, 12, 7, '#fbbf24', '#b45309', 'r2'),
            // Bal alsó rózsa kék
            rose(14, 88, 6, '#93c5fd', '#1d4ed8', 'r3'),
            // Jobb alsó rózsa kék
            rose(86, 88, 6, '#93c5fd', '#1d4ed8', 'r4'),
            // Bal indán levelek
            leaf(6, 22, 4, 7, '#86efac', -40),
            leaf(10, 42, 4, 7, '#4ade80', 30),
            leaf(6, 62, 4, 7, '#86efac', -35),
            // Jobb indán levelek
            leaf(94, 22, 4, 7, '#86efac', 40),
            leaf(90, 42, 4, 7, '#4ade80', -30),
            leaf(94, 62, 4, 7, '#86efac', 35),
          );
        } else if (dropCapStyle === 'box') {
          // ── KERETES: sarokdíszek + kék indák + arany virágok + piros rombuszok ──
          ornamentEl = mkSvg(`orn_${pIdx}`, {},
            // Dupla sarokdísz mind a 4 sarokban
            React.createElement('path', { d: 'M5,5 L20,5 L5,20 Z', fill: '#d97706', opacity: '0.6' }),
            React.createElement('path', { d: 'M5,5 L5,20 Q15,12 20,5 Z', fill: '#fbbf24', opacity: '0.4' }),
            React.createElement('path', { d: 'M95,5 L80,5 L95,20 Z', fill: '#d97706', opacity: '0.6' }),
            React.createElement('path', { d: 'M95,5 L95,20 Q85,12 80,5 Z', fill: '#fbbf24', opacity: '0.4' }),
            React.createElement('path', { d: 'M5,95 L20,95 L5,80 Z', fill: '#d97706', opacity: '0.6' }),
            React.createElement('path', { d: 'M5,95 L5,80 Q15,88 20,95 Z', fill: '#fbbf24', opacity: '0.4' }),
            React.createElement('path', { d: 'M95,95 L80,95 L95,80 Z', fill: '#d97706', opacity: '0.6' }),
            React.createElement('path', { d: 'M95,95 L95,80 Q85,88 80,95 Z', fill: '#fbbf24', opacity: '0.4' }),
            // Oldalközép indák – kék
            scroll('M-2,30 C5,38 5,44 0,50 C-5,56 5,62 -2,70', '#1d4ed8', '1.4', '0.65'),
            scroll('M102,30 C95,38 95,44 100,50 C105,56 95,62 102,70', '#1d4ed8', '1.4', '0.65'),
            // Felső közép viráginda
            scroll('M30,0 C38,8 44,4 50,-3 C56,4 62,8 70,0', '#d97706', '1.3', '0.7'),
            scroll('M30,100 C38,92 44,96 50,103 C56,96 62,92 70,100', '#d97706', '1.3', '0.7'),
            // Felső közép rózsa piros
            rose(50, -4, 6, '#fca5a5', '#dc2626', 'rb1'),
            rose(50, 104, 6, '#fca5a5', '#dc2626', 'rb2'),
            // Oldalsó virágok arany
            rose(-4, 50, 5, '#fde68a', '#d97706', 'rb3'),
            rose(104, 50, 5, '#fde68a', '#d97706', 'rb4'),
            // Rombuszok a sarkok mentén
            diamond(27, 3, 3.5, 5, '#dc2626', '0.75'),
            diamond(73, 3, 3.5, 5, '#dc2626', '0.75'),
            diamond(27, 97, 3.5, 5, '#dc2626', '0.75'),
            diamond(73, 97, 3.5, 5, '#dc2626', '0.75'),
            // Oldalon levelek
            leaf(-6, 35, 3.5, 6, '#86efac', -50),
            leaf(-6, 65, 3.5, 6, '#4ade80', 50),
            leaf(106, 35, 3.5, 6, '#86efac', 50),
            leaf(106, 65, 3.5, 6, '#4ade80', -50),
          );
        } else if (dropCapStyle === 'badge') {
          // ── MEDÁL: babérkoszorú + arany sugarak + rombuszok + kis rózsák ──
          ornamentEl = mkSvg(`orn_${pIdx}`, {},
            // 16 arany sugár
            ...[0,22.5,45,67.5,90,112.5,135,157.5,180,202.5,225,247.5,270,292.5,315,337.5].map((deg,i) => {
              const a = (deg*Math.PI)/180;
              const r1 = 46, r2 = i%4===0 ? 56 : 52;
              return React.createElement('line', { key:`ray${i}`,
                x1: 50+Math.cos(a)*r1, y1: 50+Math.sin(a)*r1,
                x2: 50+Math.cos(a)*r2, y2: 50+Math.sin(a)*r2,
                stroke: i%2===0 ? '#fbbf24' : '#d97706', strokeWidth: i%4===0?'1.8':'1', opacity:'0.7'
              });
            }),
            // Babér bal ív
            scroll('M18,75 C10,60 10,40 18,25', '#4ade80', '1.6', '0.7'),
            leaf(14,32,4,7,'#86efac',-50), leaf(11,42,4,7,'#4ade80',-60),
            leaf(14,52,4,7,'#86efac',-50), leaf(11,62,4,7,'#4ade80',-55),
            leaf(14,70,4,7,'#86efac',-45),
            // Babér jobb ív
            scroll('M82,75 C90,60 90,40 82,25', '#4ade80', '1.6', '0.7'),
            leaf(86,32,4,7,'#86efac',50), leaf(89,42,4,7,'#4ade80',60),
            leaf(86,52,4,7,'#86efac',50), leaf(89,62,4,7,'#4ade80',55),
            leaf(86,70,4,7,'#86efac',45),
            // Felső babér kötés – arany rózsa
            rose(50,14,6,'#fde68a','#d97706','rbm1'),
            // Alsó arany rózsa
            rose(50,86,6,'#fde68a','#d97706','rbm2'),
            // 4 sarok piros rombusz
            diamond(50,4,5,7,'#dc2626','0.8'),
            diamond(50,96,5,7,'#dc2626','0.8'),
            diamond(4,50,7,5,'#dc2626','0.75'),
            diamond(96,50,7,5,'#dc2626','0.75'),
            // Kis kék rombuszok a közepes sugarakon
            diamond(50,22,3.5,5,'#1d4ed8','0.7'),
            diamond(50,78,3.5,5,'#1d4ed8','0.7'),
            diamond(22,50,5,3.5,'#1d4ed8','0.7'),
            diamond(78,50,5,3.5,'#1d4ed8','0.7'),
          );
        } else if (dropCapStyle === 'classic') {
          // ── KLASSZIKUS: fekete/szürke tintarajz – liliom, leveles inda, pontozás ──
          ornamentEl = mkSvg(`orn_${pIdx}`, {},
            // Bal oldali S-inda dupla vonallal
            scroll('M12,8 C4,20 18,32 8,44 C0,56 14,68 8,82 C4,90 10,96 16,98', '#1e293b', '1.6', '0.5'),
            scroll('M15,8 C8,20 20,32 12,44 C5,56 18,68 12,82', '#475569', '0.8', '0.3'),
            leaf(8,20,4,7,'#334155',-45), leaf(14,36,4,7,'#475569',40),
            leaf(8,52,4,7,'#334155',-42), leaf(14,68,4,7,'#475569',38),
            // Jobb oldali S-inda
            scroll('M88,8 C96,20 82,32 92,44 C100,56 86,68 92,82 C96,90 90,96 84,98', '#1e293b', '1.6', '0.5'),
            scroll('M85,8 C92,20 80,32 88,44 C95,56 82,68 88,82', '#475569', '0.8', '0.3'),
            leaf(92,20,4,7,'#334155',45), leaf(86,36,4,7,'#475569',-40),
            leaf(92,52,4,7,'#334155',42), leaf(86,68,4,7,'#475569',-38),
            // Felső fleur-de-lis (liliom)
            React.createElement('path', { d:'M50,2 C47,6 44,10 46,14 C44,12 40,13 41,16 C43,20 48,18 50,14 C52,18 57,20 59,16 C60,13 56,12 54,14 C56,10 53,6 50,2 Z', fill:'#1e293b', opacity:'0.55' }),
            // Alsó fleur-de-lis
            React.createElement('path', { d:'M50,98 C47,94 44,90 46,86 C44,88 40,87 41,84 C43,80 48,82 50,86 C52,82 57,80 59,84 C60,87 56,88 54,86 C56,90 53,94 50,98 Z', fill:'#1e293b', opacity:'0.55' }),
            // Sarokpont díszek
            ...[
              [8,8],[92,8],[8,92],[92,92],
              [50,8],[50,92],[8,50],[92,50]
            ].map(([cx,cy],i) =>
              React.createElement('circle',{key:`dot${i}`,cx,cy,r:i<4?2.5:1.8,fill:'#334155',opacity:'0.45'})
            ),
            // Vízszintes vonaldísz felül-alul
            React.createElement('line',{x1:'20',y1:'5',x2:'80',y2:'5',stroke:'#1e293b',strokeWidth:'0.8',opacity:'0.3'}),
            React.createElement('line',{x1:'20',y1:'95',x2:'80',y2:'95',stroke:'#1e293b',strokeWidth:'0.8',opacity:'0.3'}),
          );
        } else if (dropCapStyle === 'gold') {
          // ── ARANY: préselt arany rozetta + indák + kék zománcpontok ──
          ornamentEl = mkSvg(`orn_${pIdx}`, {},
            // 12 arany lángsugár
            ...[0,30,60,90,120,150,180,210,240,270,300,330].map((deg,i) => {
              const a=(deg*Math.PI)/180, r1=42, r2=i%3===0?58:50;
              return React.createElement('line',{key:`g${i}`,
                x1:50+Math.cos(a)*r1,y1:50+Math.sin(a)*r1,
                x2:50+Math.cos(a)*r2,y2:50+Math.sin(a)*r2,
                stroke:i%3===0?'#fbbf24':'#d97706',strokeWidth:i%3===0?'2':'1',opacity:'0.65'
              });
            }),
            // Nagy sarok rozetta arany (4 sarok)
            rose(10,10,9,'#fde68a','#d97706','gr1'),
            rose(90,10,9,'#fde68a','#d97706','gr2'),
            rose(10,90,9,'#fde68a','#d97706','gr3'),
            rose(90,90,9,'#fde68a','#d97706','gr4'),
            // Oldalközép kisebb rozetta
            rose(50,2,5,'#fbbf24','#b45309','gr5'),
            rose(50,98,5,'#fbbf24','#b45309','gr6'),
            rose(2,50,5,'#fbbf24','#b45309','gr7'),
            rose(98,50,5,'#fbbf24','#b45309','gr8'),
            // Barokk arany inda bal
            scroll('M20,5 C12,18 20,32 12,46 C6,58 16,72 10,86', '#d97706','1.6','0.6'),
            scroll('M24,5 C18,18 24,32 18,46 C12,58 20,72 16,86', '#fbbf24','0.9','0.4'),
            leaf(14,18,4,7,'#fde68a',-45), leaf(10,34,4,7,'#fbbf24',40),
            leaf(14,50,4,7,'#fde68a',-42), leaf(10,66,4,7,'#fbbf24',38),
            // Barokk inda jobb
            scroll('M80,5 C88,18 80,32 88,46 C94,58 84,72 90,86', '#d97706','1.6','0.6'),
            scroll('M76,5 C82,18 76,32 82,46 C88,58 80,72 84,86', '#fbbf24','0.9','0.4'),
            leaf(86,18,4,7,'#fde68a',45), leaf(90,34,4,7,'#fbbf24',-40),
            leaf(86,50,4,7,'#fde68a',42), leaf(90,66,4,7,'#fbbf24',-38),
            // Kék zománc rombuszpontok
            diamond(50,5,4,6,'#1d4ed8','0.75'),
            diamond(50,95,4,6,'#1d4ed8','0.75'),
            diamond(5,50,6,4,'#1d4ed8','0.7'),
            diamond(95,50,6,4,'#1d4ed8','0.7'),
            diamond(26,5,2.5,4,'#3b82f6','0.6'),
            diamond(74,5,2.5,4,'#3b82f6','0.6'),
          );
        }

        // wrapper: position:relative hogy az SVG abszolút pozíciója működjön
        const wrapStyle = {
          position: 'relative',
          display: 'inline-block',
          float: 'left',
          marginRight: styleObj.marginRight,
          marginTop: styleObj.marginTop,
          lineHeight: styleObj.lineHeight,
        };
        // a betű spanből kivesszük a float/margin-t (a wrapper veszi át)
        const letterStyle = { ...styleObj, float: undefined, marginRight: undefined, marginTop: undefined };

        const letterEl = React.createElement('span', { style: letterStyle }, initial);
        const dropCapEl = React.createElement('span', { key: `dropcap_${pIdx}`, style: wrapStyle },
          ornamentEl,
          letterEl,
        );

        pContent = [dropCapEl, ...parseInline(remainder, `p_${pIdx}`)];
      } else {
        pContent = parseInline(para, `p_${pIdx}`);
      }
    } else {
      pContent = parseInline(para, `p_${pIdx}`);
    }

    const hasDropCapHere = pIdx === 0 && dropCapUsed;
    const textIndent = (hasDropCapHere) ? 0 : (indent ? '1.4em' : 0);
    const marginTop = (pIdx > 0 && paragraphSpacing) ? '0.65em' : 0;

    return React.createElement('div', {
      key: `para_${pIdx}`,
      style: {
        textIndent,
        marginTop,
        ...(pIdx === paragraphs.length - 1 && dropCapUsed ? { minHeight: `${(Number(dropCapSize) || 3.2) * 0.9}em` } : {})
      }
    }, ...pContent);
  });
}
