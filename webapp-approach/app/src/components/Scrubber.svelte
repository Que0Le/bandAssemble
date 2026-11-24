<script lang="ts">
  // A slidable playback progress bar shown under a video (any seat). It reads the
  // shared clock (s.playhead) and the song length (meta.base.lengthSec), so it
  // matches the real timing and stays in sync with the band; dragging it seeks —
  // the Maestro acts directly, a Player sends a seek intent. It's width:100%, so
  // it scales with whatever video area it sits under.
  import { session } from '../session.svelte';
  import { meta } from '../view.svelte';
  import { secToClock } from '../lib/util';

  const s = session!;
  const isMaestro = s.seat === 'maestro';

  // While the user drags, hold the thumb at the dragged value instead of letting
  // the ~60fps playhead yank it back; on release we seek to it.
  let dragging = $state(false);
  let dragVal = $state(0);

  const dur = $derived(meta.base.lengthSec || 0);
  const pos = $derived(dragging ? dragVal : dur ? Math.min(s.playhead, dur) : s.playhead);

  function onInput(e: Event) {
    dragging = true;
    dragVal = Number((e.target as HTMLInputElement).value);
  }
  function onChange(e: Event) {
    const v = Number((e.target as HTMLInputElement).value);
    dragging = false;
    if (isMaestro) s.seek(v);
    else s.askSeek(v);
  }
</script>

<div class="scrub">
  <input
    type="range"
    min="0"
    max={dur || 0}
    step="0.1"
    value={pos}
    disabled={dur <= 0}
    oninput={onInput}
    onchange={onChange}
    aria-label="Playback position"
  />
  <div class="time">
    <span>{secToClock(pos)}</span>
    <span>{dur ? secToClock(dur) : '--:--'}</span>
  </div>
</div>

<style>
  .scrub {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .scrub input[type='range'] {
    width: 100%;
    margin: 0;
    cursor: pointer;
    accent-color: var(--accent, #4fd1c5);
  }
  .scrub input[type='range']:disabled {
    cursor: default;
    opacity: 0.45;
  }
  .time {
    display: flex;
    justify-content: space-between;
    font-family: var(--mono, monospace);
    font-size: 0.68rem;
    color: var(--muted, #8b93a3);
  }
</style>
