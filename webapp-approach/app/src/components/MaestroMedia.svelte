<script lang="ts">
  // Maestro-only: the real recording the Maestro watches + plays aloud. The element
  // itself is the authoritative clock and sound source (see lib/audio — attach),
  // and the band follows it. Transport is driven by the TransportBar (so the
  // Maestro stays authoritative), not the element's own controls. For an audio-only
  // project the element is still here (hidden) to be the sound/clock; video shows.
  // The video area is user-resizable (drag the corner); its size is remembered per
  // project + seat. A scrubber under the video seeks the band and scales with it.
  import { onDestroy, onMount } from 'svelte';
  import { session } from '../session.svelte';
  import { activeId, meta, storeProjectMedia, getVideoSize, setVideoSize } from '../view.svelte';
  import { getMediaUrl } from '../lib/media';
  import Scrubber from './Scrubber.svelte';
  const s = session!;

  let mediaEl = $state<HTMLMediaElement | undefined>(undefined);
  let box = $state<HTMLDivElement | undefined>(undefined);
  let url = $state('');
  let name = $state('');
  let isVideo = $state(false);
  let missing = $state(false); // project names media, but its bytes aren't on this device

  // Restored once; applied as the box's initial inline size (the user then drags it).
  const saved = getVideoSize('maestro');

  onMount(async () => {
    const got = await getMediaUrl(activeId);
    if (got) {
      url = got.url;
      name = got.meta.name;
      isVideo = got.meta.type.startsWith('video/');
    } else if (meta.base.audio) {
      missing = true;
      name = meta.base.audio.fileName;
    }
  });

  // Attach the live element to the audio engine as the clock + sound. Re-runs when
  // the element (re)mounts, e.g. after loading/replacing the media.
  $effect(() => {
    s.attachMedia(mediaEl);
  });

  // Persist the resizable box's size as the user drags its corner.
  $effect(() => {
    const el = box;
    if (!el) return;
    const ro = new ResizeObserver(() => setVideoSize('maestro', el.offsetWidth, el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  });

  async function onFile(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(f);
    name = f.name;
    isVideo = f.type.startsWith('video/');
    missing = false;
    await storeProjectMedia(f);
  }

  onDestroy(() => {
    s.attachMedia(undefined);
    if (url) URL.revokeObjectURL(url);
  });
</script>

<div class="mm" class:audioOnly={!!url && !isVideo}>
  {#if url}
    {#if isVideo}
      <div class="box" bind:this={box} style={saved ? `width:${saved.w}px;height:${saved.h}px` : ''}>
        <!-- svelte-ignore a11y_media_has_caption -->
        <video class="vid" bind:this={mediaEl} src={url} playsinline preload="auto"></video>
        <Scrubber />
      </div>
    {:else}
      <!-- audio-only: kept in the DOM to be the sound + clock, no visual player -->
      <audio class="hidden-aud" bind:this={mediaEl} src={url} preload="auto"></audio>
      <div class="audstack">
        <span class="label">♪ {name}</span>
        <Scrubber />
      </div>
    {/if}
  {:else if missing}
    <label class="attach" title="This project names a recording, but its file isn't on this device — pick it to play.">
      ⚠ “{name}” isn't on this device — load it to play
      <input type="file" accept="audio/*,video/*" onchange={onFile} />
    </label>
  {:else}
    <label class="attach">
      ＋ Add the song (audio or video) to play
      <input type="file" accept="audio/*,video/*" onchange={onFile} />
    </label>
  {/if}
</div>

<style>
  .mm {
    flex: none;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    gap: 10px;
  }
  .mm.audioOnly {
    justify-content: flex-start;
  }
  /* The resizable video area: drag the bottom-right corner to resize; the size is
     remembered per project + seat. The scrubber lives inside, so it scales with it. */
  .box {
    display: flex;
    flex-direction: column;
    gap: 4px;
    resize: both;
    overflow: hidden;
    background: #000;
    border: 1px solid #2a3340;
    border-radius: 10px;
    padding: 0 6px 4px;
    width: min(100%, 560px);
    height: 36vh;
    max-width: 100%;
    min-width: 220px;
    min-height: 150px;
  }
  .vid {
    flex: 1;
    min-height: 0;
    width: 100%;
    object-fit: contain;
    background: #000;
  }
  .audstack {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: min(100%, 560px);
  }
  .hidden-aud {
    display: none;
  }
  .label {
    color: #bdf0cf;
    font-size: 0.82rem;
  }
  .attach {
    cursor: pointer;
    color: #cfe8ff;
    background: #182230;
    border: 1px dashed #2f4a5a;
    border-radius: 10px;
    padding: 8px 14px;
    font-size: 0.85rem;
  }
  .attach:hover {
    border-color: #4fd1c5;
  }
  .attach input {
    display: none;
  }
</style>
