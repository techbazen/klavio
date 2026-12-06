import { Check, Loader2, Piano, RotateCcw, Usb } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAudioEngine } from '../../../audio/engine';
import type { Hand, InputNoteEvent } from '../../../core/types';
import { toast, useAppStore } from '../../appStore';
import { Modal, Segmented, Toggle } from '../../components/common';
import { repo } from '../../data';
import { useLang } from '../../i18n';
import { navigate } from '../../router';
import { BackButton, Field, HandBadges, PlayButton, SongFacts, SplitSlider, Stepper } from './controls';
import { draftToSong } from './importApi';
import { connectRecorderInput, type RecorderInput } from './inputBridge';
import { MiniKeyboard } from './MiniKeyboard';
import { PianoRoll, type RollNote } from './PianoRoll';
import { usePreviewPlayer } from './previewPlayer';
import { MAX_RECORD_MS, TakeRecorder, rawToBeats, takeToDraft, takeToNotes, type QuantizeGrid, type Take } from './recording';
import { newId, shortDateTime } from './songTools';
import type { Tr } from './strings';

type Phase = 'setup' | 'countin' | 'recording' | 'review';
type Sig = '2/4' | '3/4' | '4/4' | '6/8';

const SIGS: Sig[] = ['2/4', '3/4', '4/4', '6/8'];
const LEAD_MS = 150;
const SCHED_AHEAD_MS = 120;

function parseSig(s: Sig) {
  const [num, den] = s.split('/').map(Number);
  return { num, den };
}

/** "Opnemen": record yourself on a MIDI piano, the on-screen keyboard or the computer keyboard. */
export function Recorder({ t, onExit }: { t: Tr; onExit: () => void }) {
  const settings = useAppStore((s) => s.settings);
  const lang = useLang();
  const [bpm, setBpm] = useState(90);
  const [sig, setSig] = useState<Sig>('4/4');
  const [metronome, setMetronome] = useState(true);
  const [countIn, setCountIn] = useState(true);
  const [phase, setPhase] = useState<Phase>('setup');
  const [midiName, setMidiName] = useState<string | null>(null);
  const [octave, setOctave] = useState(0);
  const [lit, setLit] = useState<Map<number, Hand>>(() => new Map());
  const [split, setSplit] = useState(60);
  const [count, setCount] = useState(0);
  const [pos, setPos] = useState({ bar: 1, beat: 0 });
  const [live, setLive] = useState<RollNote[]>([]);
  const [take, setTake] = useState<Take | null>(null);
  const [grid, setGrid] = useState<QuantizeGrid>('16');
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<null | 'redo' | 'exit'>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const phaseRef = useRef<Phase>('setup');
  const splitRef = useRef(split);
  splitRef.current = split;
  const metroRef = useRef(metronome);
  metroRef.current = metronome;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const recRef = useRef<TakeRecorder | null>(null);
  const t0Ref = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const inputRef = useRef<RecorderInput | null>(null);
  const songIdRef = useRef(newId());
  const lastLiveRef = useRef(0);

  const setPhaseBoth = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  // ---------------------------------------------------------------- input
  const handleNote = useCallback((e: InputNoteEvent) => {
    const audio = getAudioEngine();
    const s = settingsRef.current;
    const sound = e.source === 'touch' || e.source === 'keyboard' || (e.source === 'midi' && s.midiOutputEcho);
    if (e.type === 'on') {
      if (sound) {
        void audio.resume().catch(() => undefined);
        audio.noteOn(e.midi, e.velocity || 0.75);
      }
      const hand: Hand = e.midi < splitRef.current ? 'L' : 'R';
      setLit((prev) => new Map(prev).set(e.midi, hand));
    } else {
      if (sound) audio.noteOff(e.midi);
      setLit((prev) => {
        if (!prev.has(e.midi)) return prev;
        const next = new Map(prev);
        next.delete(e.midi);
        return next;
      });
    }
    const p = phaseRef.current;
    const rec = recRef.current;
    if (rec && (p === 'recording' || p === 'countin')) {
      if (e.type === 'on') rec.noteOn(e.midi, e.velocity || 0.75, e.timeMs);
      else rec.noteOff(e.midi, e.timeMs);
    }
  }, []);

  useEffect(() => {
    const input = connectRecorderInput({
      settings: settingsRef.current,
      onNote: handleNote,
      onMidiName: setMidiName,
      onOctaveChange: setOctave,
    });
    inputRef.current = input;
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      input.dispose();
      inputRef.current = null;
      getAudioEngine().allNotesOff();
    };
  }, [handleNote]);

  const press = useCallback((midi: number) => inputRef.current?.touch('on', midi), []);
  const release = useCallback((midi: number) => inputRef.current?.touch('off', midi), []);
  const changeOctave = (s: number) => {
    const v = Math.max(-3, Math.min(2, s));
    inputRef.current?.setOctaveShift(v);
    setOctave(v);
  };

  // ---------------------------------------------------------------- recording
  const stop = useCallback(
    (reason?: 'max') => {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
      const now = performance.now();
      const rec = recRef.current;
      recRef.current = null;
      inputRef.current?.releaseLocal();
      getAudioEngine().allNotesOff();
      setLit(new Map());
      const wasCountIn = phaseRef.current === 'countin';
      if (!rec || wasCountIn) {
        setPhaseBoth('setup');
        return;
      }
      rec.closeAll(now);
      const { num, den } = parseSig(sig);
      const tk: Take = { t0: t0Ref.current, bpm, num, den, notes: rec.notes.slice() };
      if (takeToNotes(tk, 'off', splitRef.current).length === 0) {
        setNotice(t('recEmpty'));
        setPhaseBoth('setup');
        return;
      }
      if (reason === 'max') toast(t('recMax'));
      setTake(tk);
      songIdRef.current = newId();
      setTitle(t('recDefaultTitle', { date: shortDateTime(Date.now(), lang) }));
      setPhaseBoth('review');
    },
    [bpm, sig, t, lang],
  );

  const start = () => {
    const audio = getAudioEngine();
    void audio.resume().catch(() => undefined);
    setNotice(null);
    const { num, den } = parseSig(sig);
    const clickBeats = 4 / den;
    const msPerClick = (60000 / bpm) * clickBeats;
    const tStart = performance.now() + LEAD_MS;
    const countInMs = countIn ? num * msPerClick : 0;
    const t0 = tStart + countInMs;
    t0Ref.current = t0;
    recRef.current = new TakeRecorder();
    setLive([]);
    setPos({ bar: 1, beat: 0 });
    setCount(countIn ? num : 0);
    setPhaseBoth(countIn ? 'countin' : 'recording');
    let click = 0;
    let lastBar = -1;
    let lastBeat = -1;
    let lastCount = -1;
    timerRef.current = setInterval(() => {
      const now = performance.now();
      for (;;) {
        const tc = tStart + click * msPerClick;
        if (tc > now + SCHED_AHEAD_MS) break;
        const inCountIn = tc < t0 - 1;
        if (tc >= now - 50 && (inCountIn || metroRef.current)) audio.clickPerf(click % num === 0, tc / 1000);
        click++;
      }
      if (now < t0) {
        const c = Math.max(1, Math.ceil((t0 - now) / msPerClick));
        if (c !== lastCount) {
          lastCount = c;
          setCount(c);
        }
        return;
      }
      if (phaseRef.current === 'countin') setPhaseBoth('recording');
      const clicks = (now - t0) / msPerClick;
      const bar = Math.floor(clicks / num) + 1;
      const beat = Math.floor(clicks % num);
      if (bar !== lastBar || beat !== lastBeat) {
        lastBar = bar;
        lastBeat = beat;
        setPos({ bar, beat });
      }
      if (now - lastLiveRef.current > 150 && recRef.current) {
        lastLiveRef.current = now;
        const raw = recRef.current.snapshot(now);
        setLive(rawToBeats(raw, t0, bpm).map((n) => ({ ...n, hand: n.midi < splitRef.current ? 'L' : 'R' })));
      }
      if (now - t0 > MAX_RECORD_MS) stop('max');
    }, 25);
  };

  // Stop when the app goes to the background: keep what was played so far.
  useEffect(() => {
    const onVis = () => {
      if (document.hidden && (phaseRef.current === 'recording' || phaseRef.current === 'countin')) stop();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [stop]);

  // ---------------------------------------------------------------- review
  const song = useMemo(() => {
    if (!take) return null;
    try {
      return draftToSong(takeToDraft(take, grid, split, 'preview', ''), songIdRef.current);
    } catch (e) {
      console.error('recording preview failed', e);
      return null;
    }
  }, [take, grid, split]);
  const preview = usePreviewPlayer(phase === 'review' ? song : null);

  const save = async () => {
    if (!take || saving) return;
    const name = title.trim() || t('recDefaultTitle', { date: shortDateTime(Date.now(), lang) });
    setSaving(true);
    try {
      preview.stop();
      const base = draftToSong(takeToDraft(take, grid, split, name, artist.trim()), songIdRef.current);
      const saved = await repo.saveSong({ ...base, title: name, artist: artist.trim(), updatedAt: Date.now() });
      toast(t('savedOne', { title: saved.title }));
      navigate({ name: 'song', id: saved.id }, { replace: true });
    } catch (e) {
      console.error('save recording failed', e);
      toast(t('saveFailed'), 'err');
      setSaving(false);
    }
  };

  const discard = (then: 'redo' | 'exit') => {
    preview.stop();
    setConfirm(null);
    setTake(null);
    setPhaseBoth('setup');
    if (then === 'exit') onExit();
  };

  const requestExit = () => {
    if (phase === 'recording' || phase === 'countin') stop();
    else if (phase === 'review') setConfirm('exit');
    else onExit();
  };

  const recording = phase === 'recording' || phase === 'countin';
  const { num } = parseSig(sig);

  return (
    <div className="ar-rec">
      <div className="ar-stage-head">
        <BackButton t={t} onClick={requestExit} disabled={saving} />
        <h1>{phase === 'review' ? t('recReviewTitle') : t('recTitle')}</h1>
        {phase !== 'review' && <p className="muted ar-lead">{t('recLead')}</p>}
      </div>

      {phase !== 'review' ? (
        <>
          <div className="ar-rec-grid">
            <section className="card ar-side-card ar-rec-settings" aria-label={t('settingsTitle')}>
              <Field label={t('recTempo')}>
                <Stepper
                  value={bpm}
                  display={t('bpm', { n: bpm })}
                  onDec={() => setBpm((v) => Math.max(40, v - 5))}
                  onInc={() => setBpm((v) => Math.min(200, v + 5))}
                  canDec={!recording && bpm > 40}
                  canInc={!recording && bpm < 200}
                  decLabel={t('tempoSlower')}
                  incLabel={t('tempoFaster')}
                />
              </Field>
              <Field label={t('recTime')}>
                <div className={`ar-seg-wrap ${recording ? 'disabled' : ''}`}>
                  <Segmented<Sig> value={sig} onChange={(v) => !recording && setSig(v)} options={SIGS.map((s) => ({ value: s, label: s }))} />
                </div>
              </Field>
              <div className="ar-toggle-row">
                <span>{t('recMetronome')}</span>
                <Toggle checked={metronome} onChange={setMetronome} label={t('recMetronome')} />
              </div>
              <div className="ar-toggle-row">
                <span>{t('recCountIn')}</span>
                <Toggle checked={countIn} onChange={(v) => !recording && setCountIn(v)} label={t('recCountIn')} />
              </div>
            </section>

            <section className={`ar-rec-stage ${recording ? 'live' : ''}`} aria-live="polite">
              <div className="ar-rec-input">
                {midiName ? (
                  <span className="ar-input-chip on">
                    <Usb size={16} aria-hidden="true" />
                    {t('recInputMidi', { name: midiName })}
                  </span>
                ) : (
                  <span className="ar-input-chip">
                    <Piano size={16} aria-hidden="true" />
                    {t('recInputHint')}
                  </span>
                )}
              </div>

              <div className="ar-rec-center">
                <button
                  type="button"
                  className={`ar-rec-btn ${recording ? 'on' : ''}`}
                  onClick={() => (recording ? stop() : start())}
                  aria-label={recording ? t('recStop') : t('recStart')}
                  aria-pressed={recording}
                >
                  <span className="ar-rec-glyph" aria-hidden="true" />
                </button>
                <div className="ar-rec-status">
                  {phase === 'countin' ? (
                    <>
                      <span key={count} className="ar-count num">
                        {count}
                      </span>
                      <span className="ar-rec-sub">{t('recGetReady')}</span>
                    </>
                  ) : phase === 'recording' ? (
                    <>
                      <span className="ar-rec-live">
                        <span className="ar-rec-dot" aria-hidden="true" />
                        {t('recRecording')}
                      </span>
                      <span className="ar-rec-sub num">{t('recBar', { n: pos.bar })}</span>
                      <span className="ar-beats" aria-hidden="true">
                        {Array.from({ length: num }, (_, i) => (
                          <span key={i} className={i === pos.beat ? 'on' : ''} />
                        ))}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="ar-rec-title">{t('recStart')}</span>
                      <span className="ar-rec-sub">{notice ?? t('recTryKeys')}</span>
                    </>
                  )}
                </div>
              </div>

              {recording && (
                <PianoRoll
                  notes={live}
                  lengthBeats={0}
                  timeSigs={[{ beat: 0, ...parseSig(sig) }]}
                  followBeats={(4 * num * 4) / parseSig(sig).den}
                  height={120}
                  label={t('rollLabel')}
                  className="ar-rec-roll"
                />
              )}
            </section>
          </div>

          <p className="muted small ar-kb-hint">{t('recInputTouch')}</p>
          <MiniKeyboard t={t} octaveShift={octave} onOctave={changeOctave} lit={lit} split={split} onPress={press} onRelease={release} />
        </>
      ) : (
        <>
          <div className="ar-preview-grid">
            <section className="card ar-preview-card" aria-label={t('previewTitle')}>
              <PianoRoll
                notes={song?.notes ?? []}
                lengthBeats={song?.lengthBeats ?? 0}
                timeSigs={song?.timeSigs}
                sections={song?.sections}
                split={split}
                player={preview.player}
                onSeek={preview.seek}
                height={240}
                label={t('rollLabel')}
                emptyText={t('rollEmpty')}
              />
              <div className="ar-roll-bar">
                <PlayButton t={t} state={preview.state} onToggle={preview.toggle} disabled={!song?.notes.length} />
                {song && <HandBadges notes={song.notes} t={t} />}
                <span className="ar-roll-hint muted small">{t('rollHint')}</span>
              </div>
              {song && <SongFacts song={song} t={t} />}
            </section>

            <div className="ar-side">
              <section className="card ar-side-card" aria-label={t('settingsTitle')}>
                <div className="field">
                  <label htmlFor="ar-rec-title">{t('fieldTitle')}</label>
                  <input id="ar-rec-title" className="input ar-title-input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder={t('titlePh')} />
                </div>
                <div className="field">
                  <label htmlFor="ar-rec-artist">{t('fieldArtist')}</label>
                  <input id="ar-rec-artist" className="input" value={artist} maxLength={120} onChange={(e) => setArtist(e.target.value)} placeholder={t('artistPh')} />
                </div>
                <Field label={t('recQuantize')}>
                  <div className="ar-seg-wrap">
                    <Segmented<QuantizeGrid>
                      value={grid}
                      onChange={setGrid}
                      options={[
                        { value: 'off', label: t('qOff') },
                        { value: '8', label: t('q8') },
                        { value: '16', label: t('q16') },
                      ]}
                    />
                  </div>
                  <p className="ar-caption">{t('recQuantizeCap')}</p>
                </Field>
                <SplitSlider id="ar-rec-split" t={t} value={split} onChange={setSplit} />
              </section>
            </div>
          </div>

          <div className="ar-actionbar">
            <button type="button" className="btn big ghost" onClick={() => setConfirm('redo')} disabled={saving}>
              <RotateCcw size={20} aria-hidden="true" />
              {t('recRedo')}
            </button>
            <span className="ar-actionbar-spacer" />
            <button type="button" className="btn big primary ar-save" onClick={save} disabled={saving || !song?.notes.length}>
              {saving ? <Loader2 size={20} className="ar-spin" aria-hidden="true" /> : <Check size={22} aria-hidden="true" />}
              {saving ? t('saving') : t('saveAndPractice')}
            </button>
          </div>
        </>
      )}

      {confirm && (
        <Modal onClose={() => setConfirm(null)} labelledBy="ar-rec-discard">
          <div className="ar-modal">
            <h2 id="ar-rec-discard">{t('recDiscardTitle')}</h2>
            <p className="muted">{t('recDiscardBody')}</p>
            <div className="ar-modal-actions">
              <button type="button" className="btn big" onClick={() => setConfirm(null)}>
                {t('keepGoing')}
              </button>
              <button type="button" className="btn big primary" onClick={() => discard(confirm)}>
                {t('recDiscardYes')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
