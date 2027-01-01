import { describe, expect, it } from 'vitest';
import {
  buildMediaSetsJson,
  buildQueueM3u,
  parseM3u,
  parseMediaSetsJson,
  MEDIA_SETS_FORMAT,
  type PlaylistLibraryFile,
} from '../../src/media/playlist';

const library: PlaylistLibraryFile[] = [
  { path: '/home/user/Music/one.mp3', name: 'one.mp3', kind: 'audio' },
  { path: '/home/user/Music/two.mp3', name: 'two.mp3', kind: 'audio' },
  { path: '/home/user/media/clip.mp4', name: 'clip.mp4', kind: 'video' },
  { path: '/home/user/media/pic.png', name: 'pic.png', kind: 'image' },
];

describe('media playlist import/export', () => {
  it('round-trips sets JSON with validation', () => {
    const json = buildMediaSetsJson([
      { name: 'Road trip', kind: 'playlist', paths: ['/home/user/Music/one.mp3', '/home/user/media/clip.mp4'] },
      { name: 'Slides', kind: 'images', paths: ['/home/user/media/pic.png'] },
    ]);
    const parsed = JSON.parse(json);
    expect(parsed.format).toBe(MEDIA_SETS_FORMAT);
    const res = parseMediaSetsJson(json);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.sets.map((s) => [s.name, s.kind, s.paths.length])).toEqual([
      ['Road trip', 'playlist', 2],
      ['Slides', 'images', 1],
    ]);
  });

  it('rejects malformed JSON and skips invalid sets', () => {
    expect(parseMediaSetsJson('not json').ok).toBe(false);
    expect(parseMediaSetsJson('[]').ok).toBe(false);
    expect(parseMediaSetsJson(JSON.stringify({ format: 'other', version: 1, sets: [] })).ok).toBe(false);
    expect(parseMediaSetsJson(JSON.stringify({ format: MEDIA_SETS_FORMAT, version: 1, sets: [] })).ok).toBe(false);
    const mixed = parseMediaSetsJson(
      JSON.stringify({
        format: MEDIA_SETS_FORMAT,
        version: 1,
        sets: [
          { name: 'Good', kind: 'playlist', paths: ['/home/user/a.mp3', '/home/user/../system/bad', '/home/user/a.mp3'] },
          { name: 'Bad kind', kind: 'radio', paths: ['/home/user/a.mp3'] },
          { name: 'Bad path', kind: 'playlist', paths: ['/system/nope.mp3'] },
        ],
      }),
    );
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.sets).toHaveLength(1);
    expect(mixed.sets[0]?.paths).toEqual(['/home/user/a.mp3']);
    expect(mixed.skipped).toBe(2);
  });

  it('builds an M3U queue and parses M3U entries by path and basename', () => {
    const m3u = buildQueueM3u(
      [
        { path: '/home/user/Music/one.mp3', name: 'one.mp3' },
        { path: '/home/user/media/clip.mp4', name: 'clip.mp4' },
      ],
      'My\nqueue',
    );
    expect(m3u).toContain('#EXTM3U');
    expect(m3u).toContain('#PLAYLIST:My queue');
    expect(m3u).toContain('#EXTINF:-1,one.mp3\n/home/user/Music/one.mp3');

    const parsed = parseM3u(
      '#EXTM3U\n#PLAYLIST:Drive\n/home/user/Music/one.mp3\nMusic/two.mp3\nclip.mp4\nmissing.mp3\n',
      library,
      'fallback',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.set.name).toBe('Drive');
    expect(parsed.set.kind).toBe('playlist');
    expect(parsed.set.paths).toEqual(['/home/user/Music/one.mp3', '/home/user/Music/two.mp3', '/home/user/media/clip.mp4']);
    expect(parsed.total).toBe(4);
    expect(parsed.matched).toBe(3);
  });

  it('classifies image/video playlists and rejects empty or unmatched files', () => {
    const images = parseM3u('#EXTM3U\npic.png\n', library, 'Photos');
    expect(images.ok).toBe(true);
    if (images.ok) {
      expect(images.set.name).toBe('Photos');
      expect(images.set.kind).toBe('images');
    }
    const videos = parseM3u('#EXTM3U\nclip.mp4\n', library);
    expect(videos.ok && videos.set.kind).toBe('videos');
    expect(parseM3u('#EXTM3U\n', library).ok).toBe(false);
    expect(parseM3u('#EXTM3U\nnope.mp3\n', library).ok).toBe(false);
  });
});
