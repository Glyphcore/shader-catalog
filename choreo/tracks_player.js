// WebAudio playback of the extra tracks (everything but the song). The song stays the <audio> element: it is the master clock, and
// this player only follows it. One AudioBufferSource per clip, scheduled against the playhead through tracks_core's schedule(),
// each through its own fade gain and panner into a gain node per track, then one master. Any play, seek or edit starts the schedule
// again from where the playhead is; a clip that was already sounding comes back through a few milliseconds of ramp, so nothing clicks.
import * as T from "./tracks_core.js";

const LEAD = 0.06;            // seconds between "now" and the first scheduled sound, so the graph is never late
const DECLICK = 0.004;        // the ramp a clip entering mid-way (or leaving early) gets
const DRIFT = 0.035;          // the clip clock and the show clock may differ this much before the schedule is restarted
const SETTLE = 0.45;          // seconds after a (re)start in which the song element is still waking up: no drift correction

// the doc as the player schedules it: every track audible and at unity, so gain, pan, mute and solo can be changed live on the nodes
function plain(doc) {
  const d = JSON.parse(JSON.stringify(doc));
  for (const t of d.tracks) { t.gain_db = 0; t.pan = 0; t.mute = false; t.solo = false; }
  return d;
}
export class Player {
  // host = { audio, getDoc(), buffer(srcId) -> AudioBuffer | null }
  constructor(host) {
    this.host = host; this.ctx = null; this.master = null; this.tracks = new Map(); this.voices = [];
    this.active = false; this.anchorCtx = 0; this.anchorT = 0; this.speed = 1; this.settleUntil = 0; this.sig = "";
    this.resync = false; this.volume = 1; this.lastStart = 0; this.starts = 0;
  }
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC({ latencyHint: "interactive" });
      this.master = this.ctx.createGain(); this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
  }
  trackNode(track) {
    let n = this.tracks.get(track.id);
    if (!n) { n = this.ctx.createGain(); n.gain.value = 0; n.connect(this.master); this.tracks.set(track.id, n); }
    return n;
  }
  // gain and mute / solo of the tracks, live, without touching the sounding clips; pan of each voice
  applyTracks() {
    if (!this.ctx) return;
    const doc = this.host.getDoc(), ok = new Set(T.audible(doc)), now = this.ctx.currentTime;
    for (const track of doc.tracks) {
      if (track.kind === "song") continue;
      const node = this.trackNode(track), v = ok.has(track.id) ? T.dbToLin(track.gain_db) : 0;
      node.gain.cancelScheduledValues(now); node.gain.setTargetAtTime(v, now, 0.008);
    }
    for (const v of this.voices) { const tr = T.findTrack(doc, v.track); if (tr) v.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, tr.pan + v.clipPan)), now, 0.008); }
  }
  // what the player depends on besides the tracks' live settings: clips, sources and which buffers are ready
  signature() { return String(this.host.rev()); }
  stopVoices(fast = true) {
    const now = this.ctx ? this.ctx.currentTime : 0;
    for (const v of this.voices) {
      try {
        v.gain.gain.cancelScheduledValues(now);
        v.gain.gain.setValueAtTime(v.gain.gain.value, now);
        v.gain.gain.linearRampToValueAtTime(0, now + (fast ? DECLICK : 0.02));
        v.src.stop(now + (fast ? DECLICK : 0.02) + 0.005);
      } catch { /* already finished */ }
    }
    this.voices = [];
  }
  stop() { if (this.active) this.stopVoices(); this.active = false; }
  // (re)start the schedule from show time t
  start(t, speed = 1) {
    const ctx = this.ensure();
    if (!ctx) return;
    this.stopVoices();
    t += LEAD * speed;                                        // the song is already playing: the first sound is where it will be when the graph is ready
    this.active = true; this.speed = speed; this.anchorT = t; this.anchorCtx = ctx.currentTime + LEAD; this.settleUntil = performance.now() + SETTLE * 1000;
    this.sig = this.signature(); this.starts++; this.lastStart = performance.now();
    const doc = this.host.getDoc(), items = T.schedule(plain(doc), t, null).filter((i) => i.kind !== "song");
    this.applyTracks();
    for (const it of items) {
      const buf = this.host.buffer(it.src);
      if (!buf) continue;
      const track = T.findTrack(doc, it.track), when = this.anchorCtx + it.when / speed;
      const src = ctx.createBufferSource(), gain = ctx.createGain(), pan = ctx.createStereoPanner();
      src.buffer = buf; src.playbackRate.value = it.rate * speed;
      pan.pan.value = Math.max(-1, Math.min(1, track.pan + it.pan));
      if (it.loop) { src.loop = true; src.loopStart = it.loop_start; src.loopEnd = Math.min(buf.duration, it.loop_end || buf.duration); }
      src.connect(gain); gain.connect(pan); pan.connect(this.trackNode(track));
      const g = gain.gain, e = it.env.map((x) => x.slice()), last = e.length - 1, mid = it.when === 0 && (it.offset > it.loop_start + 1e-6 || e[0][1] > 0);
      if (e[last][1] > 0 && it.dur > 4 * DECLICK * speed) { e[last][0] -= DECLICK * speed; e.push([it.dur, 0]); }       // never end on a step
      if (mid) { g.setValueAtTime(0, when); g.linearRampToValueAtTime(e[0][1], when + DECLICK); } else g.setValueAtTime(e[0][1], when);
      for (let k = 1; k < e.length; k++) g.linearRampToValueAtTime(e[k][1], when + Math.max(e[k][0] / speed, k === 1 && mid ? DECLICK : 0));
      const end = when + it.dur / speed;
      if (it.loop) { src.start(when, it.offset); src.stop(end + 0.01); } else { src.start(when, it.offset, it.dur * it.rate + 0.005); }
      this.voices.push({ src, gain, pan, track: it.track, clipPan: it.pan });
      src.onended = () => { this.voices = this.voices.filter((v) => v.src !== src); try { src.disconnect(); gain.disconnect(); pan.disconnect(); } catch { /* gone */ } };
    }
  }
  // the show clock where the clips believe it is
  expected() { return this.anchorT + Math.max(0, this.ctx.currentTime - this.anchorCtx) * this.speed; }
  // called every frame: appT = the show time, playing = the transport, sound = the sound box
  frame(appT, playing, speed, sound) {
    if (!(playing && sound)) { this.stop(); return; }
    if (!this.active || this.resync) { this.resync = false; this.start(appT, speed); return; }
    if (this.speed !== speed) { this.start(appT, speed); return; }
    const sig = this.signature();
    if (sig !== this.sig) { this.start(appT, speed); return; }
    if (performance.now() > this.settleUntil && Math.abs(appT - this.expected()) > DRIFT) this.start(appT, speed);
  }
  // play one clip's source alone (the clip inspector's preview); returns a stop function
  audition(buf, offset, dur, gainDb = 0, rate = 1, pan = 0) {
    const ctx = this.ensure();
    if (!ctx || !buf) return () => {};
    const src = ctx.createBufferSource(), g = ctx.createGain(), p = ctx.createStereoPanner(), now = ctx.currentTime + 0.02;
    src.buffer = buf; src.playbackRate.value = rate; g.gain.value = T.dbToLin(gainDb); p.pan.value = pan;
    src.connect(g); g.connect(p); p.connect(this.master);
    src.start(now, offset, dur * rate);
    return () => { try { g.gain.setTargetAtTime(0, ctx.currentTime, 0.01); src.stop(ctx.currentTime + 0.05); } catch { /* ended */ } };
  }
  // for scripts and checks: what is sounding, and how far the clip clock is from the show clock
  info(appT) {
    return { active: this.active, voices: this.voices.length, state: this.ctx ? this.ctx.state : "none", starts: this.starts,
      drift: this.ctx && this.active ? this.expected() - appT : null };
  }
}
