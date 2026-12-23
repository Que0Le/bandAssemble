<script lang="ts">
  // A device-local "play-along" reference video that rides ALONG with the session
  // instead of driving it. The chart keeps scrolling off the shared master clock
  // exactly as before; this element is a PASSENGER slaved to that clock + an
  // alignment offset, so a drummer can watch/hear their own reference video while
  // still following the band. The VIDEO bytes are retained per project in IndexedDB
  // (lib/media 'ref' slot) and never shared; the OFFSET, though, is shared on the
  // Base keyed by filename, so another device that later loads a video with the same
  // name reuses the alignment instead of re-setting it.
  import { onDestroy, onMount } from 'svelte';
  import { session } from '../session.svelte';
  import { activeId, storeReferenceMedia, getReferenceOffset, meta } from '../view.svelte';
  import { getMediaUrl, deleteMedia, storageEstimate } from '../lib/media';
  import { r2 } from '../lib/util';
  import Scrubber from './Scrubber.svelte';

  const s = session!;

  let videoEl = $state<HTMLVideoElement | undefined>(undefined);
  let url = $state('');
  let name = $state('');
  let offset = $state(0);
  let muted = $state(true); // default silent: avoids clashing with the band, and a
  // muted element is allowed to auto-follow play() without a per-device gesture.
  let storageText = $state('');

  onMount(async () => {
    await load();
    void refreshStorage();
  });

  // Follow the shared offset for the loaded video's filename: seeds it when the video
  // loads, and picks up a value that arrives later (a project sync on join, or another
  // device aligning the same filename mid-session).
  $effect(() => {
    if (!name) return;
    const shared = meta.base.refOffsets?.[name];
    if (typeof shared === 'number' && shared !== offset) offset = shared;
  });

  async function load() {
    const got = await getMediaUrl(activeId, 'ref');
    if (url) URL.revokeObjectURL(url);
    if (got) {
      url = got.url;
      name = got.meta.name;
      offset = getReferenceOffset(name); // reuse any shared alignment for this filename
    } else {
      url = '';
      name = '';
    }
  }

  async function onFile(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    await storeReferenceMedia(f);
    await load();
    void refreshStorage();
  }

  async function clear() {
    await deleteMedia(activeId, 'ref');
    if (url) URL.revokeObjectURL(url);
    url = '';
    name = '';
    void refreshStorage();
  }

  function nudge(d: number) {
    offset = r2(offset + d);
    s.setReferenceOffset(name, offset);
  }
  function onOffsetInput(e: Event) {
    const n = Number((e.target as HTMLInputElement).value);
    offset = Number.isFinite(n) ? n : 0;
    s.setReferenceOffset(name, offset);
  }

  async function refreshStorage() {
    const est = await storageEstimate();
    if (est && est.quota) {
      const mb = (b: number) => Math.round(b / 1048576);
      storageText = `On this device: ${mb(est.usage)} / ${mb(est.quota)} MB`;
    } else storageText = '';
  }

  // Slave the element to the session clock. This $effect re-runs whenever its
  // reactive reads change — s.playhead advances ~60fps via the session's own rAF
  // driver, so this effectively ticks every frame — plus on offset / play-state /
  // rate changes. The chart sync is untouched; we only follow it.
  const DRIFT = 0.15; // seconds of tolerance before a hard (re-buffering) correction
  $effect(() => {
    const el = videoEl;
    const head = s.playhead; // dep: master/song time (seconds)
    const off = offset; // dep
    const playing = s.uiState === 'playing'; // dep
    const rate = s.rate; // dep
    if (!el || !url) return;
    const target = Math.max(0, head + off);
    if (el.playbackRate !== rate) el.playbackRate = rate;
    // Only correct past the tolerance: setting currentTime forces a seek/re-buffer.
    if (Math.abs(el.currentTime - target) > DRIFT) {
      try {
        el.currentTime = target;
      } catch {
        /* element not seekable yet (metadata still loading) */
      }
    }
    if (playing && el.paused) void el.play().catch(() => {});
    if (!playing && !el.paused) el.pause();
  });

  onDestroy(() => {
    if (url) URL.revokeObjectURL(url);
  });
</script>

<div class="refvid" class:loaded={!!url}>
  {#if url}
    <div class="vidstack">
      <!-- svelte-ignore a11y_media_has_caption -->
      <video class="vid" bind:this={videoEl} src={url} {muted} playsinline preload="auto"></video>
      <Scrubber />
    </div>
    <div class="ctrls">
      <span class="name" title={name}>🎬 {name}</span>

      <span class="offset" title="Shift this video against the song so a count-in / different intro lines up. Positive = the video leads the chart.">
        align
        <button onclick={() => nudge(-1)} aria-label="back 1 second">−1</button>
        <button onclick={() => nudge(-0.1)} aria-label="back 0.1 second">−0.1</button>
        <input type="number" step="0.1" value={offset} oninput={onOffsetInput} />
        <button onclick={() => nudge(0.1)} aria-label="forward 0.1 second">+0.1</button>
        <button onclick={() => nudge(1)} aria-label="forward 1 second">+1</button>
        s
      </span>

      <label class="sound" title="Play this video's own audio. Off by default so it doesn't clash with the band's sound.">
        <input type="checkbox" checked={!muted} onchange={(e) => (muted = !(e.target as HTMLInputElement).checked)} />
        sound
      </label>

      {#if storageText}<span class="store" title="Browser storage used by all kept media on this device.">{storageText}</span>{/if}

      <label class="replace" title="Replace this reference video.">
        replace<input type="file" accept="video/*,audio/*" onchange={onFile} />
      </label>
      <button class="clear" onclick={clear} title="Remove this device's reference video (the song and chart are untouched).">clear</button>
    </div>
  {:else}
    <label class="add" title="Add your own play-along video (kept on this device). It follows the band's playback; it never changes the song or the chart.">
      ＋ Add a play-along video (yours, kept on this device)
      <input type="file" accept="video/*,audio/*" onchange={onFile} />
    </label>
  {/if}
</div>

<style>
  .refvid {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  /* Column shrink-wrapped to the video, so the scrubber under it matches the
     video's width (scales with the video view). */
  .vidstack {
    display: inline-flex;
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
    max-width: 100%;
  }
  .vid {
    max-height: 30vh;
    max-width: 100%;
    background: #000;
    border: 1px solid #2a3340;
    border-radius: 10px;
  }
  .ctrls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 6px 12px;
    font-size: 0.76rem;
    color: var(--muted, #8b93a3);
  }
  .ctrls .name {
    max-width: 40vw;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #bdf0cf;
  }
  .offset {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .offset input {
    width: 4.5em;
    padding: 2px 4px;
    background: #0e1620;
    color: var(--fg, #e6edf3);
    border: 1px solid var(--line, #2a3340);
    border-radius: 6px;
    font-family: var(--mono, monospace);
  }
  .ctrls button,
  .replace {
    cursor: pointer;
    padding: 2px 7px;
    color: var(--fg, #e6edf3);
    background: #182230;
    border: 1px solid var(--line, #2a3340);
    border-radius: 6px;
    font-size: 0.74rem;
  }
  .ctrls button:hover,
  .replace:hover {
    border-color: var(--accent, #4fd1c5);
  }
  .clear:hover {
    border-color: #ff6b6b;
    color: #ff9c9c;
  }
  .sound {
    cursor: pointer;
    user-select: none;
  }
  .store {
    font-family: var(--mono, monospace);
    font-size: 0.7rem;
  }
  .replace input,
  .add input {
    display: none;
  }
  .add {
    cursor: pointer;
    color: #cfe8ff;
    background: #141d28;
    border: 1px dashed #2f4a5a;
    border-radius: 10px;
    padding: 6px 12px;
    font-size: 0.8rem;
  }
  .add:hover {
    border-color: #4fd1c5;
  }
</style>
