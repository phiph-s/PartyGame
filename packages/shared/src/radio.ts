/*
 * Background music = public internet radio. The room's station is server state (server/src/radio.ts
 * picks it from radio-browser.info), every browser streams it itself.
 */

export interface Station {
  id: string;
  name: string;
  genre: string;
  /** HTTPS MP3 stream */
  url: string;
  home?: string;
}

/** used while radio-browser is unreachable, and by a client whose room station won't play */
export const FALLBACK_STATIONS: Station[] = [
  { id: 'fb-fip', name: 'FIP', genre: 'Eklektisch', url: 'https://icecast.radiofrance.fr/fip-midfi.mp3', home: 'https://www.radiofrance.fr/fip' },
  { id: 'fb-rp', name: 'Radio Paradise', genre: 'Eklektisch', url: 'https://stream.radioparadise.com/mp3-128', home: 'https://radioparadise.com' },
  { id: 'fb-fipjazz', name: 'FIP Jazz', genre: 'Jazz', url: 'https://icecast.radiofrance.fr/fipjazz-midfi.mp3', home: 'https://www.radiofrance.fr/fip' },
  { id: 'fb-rockantenne', name: 'Rock Antenne', genre: 'Rock', url: 'https://mp3channels.webradio.antenne.de/rockantenne', home: 'https://www.rockantenne.de' },
  { id: 'fb-fipgroove', name: 'FIP Groove', genre: 'Funk', url: 'https://icecast.radiofrance.fr/fipgroove-midfi.mp3', home: 'https://www.radiofrance.fr/fip' },
  { id: 'fb-fipreggae', name: 'FIP Reggae', genre: 'Reggae', url: 'https://icecast.radiofrance.fr/fipreggae-midfi.mp3', home: 'https://www.radiofrance.fr/fip' },
  { id: 'fb-fiprock', name: 'FIP Rock', genre: 'Rock', url: 'https://icecast.radiofrance.fr/fiprock-midfi.mp3', home: 'https://www.radiofrance.fr/fip' },
];

/** the Kofferradio dial shows this many stations (the running one included) */
export const DIAL_STATIONS = 4;
