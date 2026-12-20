import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Circle, Mic, RotateCcw, Square, X } from 'lucide-react';
import { api, ApiError } from '../api';
import type { Memory } from '../types';

type Phase = 'idle' | 'starting' | 'recording' | 'saving' | 'error';

const CANDIDATE_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];

function pickMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const type of CANDIDATE_TYPES) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

function clock(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function describeError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'الميكروفون مرفوض. افتح إعدادات التطبيق أو المتصفح وامنح إذن الميكروفون، ثم أعد المحاولة.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'لا يوجد ميكروفون متاح على هذا الجهاز.';
  }
  if (name === 'NotReadableError') {
    return 'الميكروفون مشغول بتطبيق آخر. أغلق التطبيق الآخر وأعد المحاولة.';
  }
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return 'تعذر إكمال التسجيل. حاول مرة أخرى.';
}

export function Recorder({
  onSaved,
  onRecorded,
  onClose,
  defaultCategory = 'تسجيلات',
}: {
  onSaved?: (memory: Memory) => void;
  onRecorded?: (file: File) => void;
  onClose: () => void;
  defaultCategory?: string;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [retryBlob, setRetryBlob] = useState<{ blob: Blob; memoryId: string | null; mime: string } | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const cancelledRef = useRef(false);

  useEffect(() => () => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  function startTimer() {
    startedAtRef.current = Date.now();
    setSeconds(0);
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 250);
  }

  function stopTracks() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  async function start() {
    setError('');
    setStatus('');
    setRetryBlob(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setPhase('error');
      setError('هذا المتصفح لا يدعم التسجيل الصوتي. استخدم التطبيق أو متصفحًا حديثًا.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setPhase('error');
      setError('هذا المتصفح لا يدعم التسجيل الصوتي.');
      return;
    }
    setPhase('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      streamRef.current = stream;
      const mimeType = pickMime();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      cancelledRef.current = false;
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        stopTracks();
        setPhase('error');
        setError('توقف التسجيل بسبب خطأ في الميكروفون. حاول مرة أخرى.');
      };
      recorder.onstop = () => {
        stopTracks();
        const durationMs = Date.now() - startedAtRef.current;
        const type = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type });
        if (cancelledRef.current) {
          setPhase('idle');
          setSeconds(0);
          return;
        }
        if (durationMs < 1000 || blob.size < 512) {
          setPhase('error');
          setError('التسجيل قصير جدًا. سجّل ثانية واحدة على الأقل.');
          return;
        }
        if (onRecorded) {
          const extension = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
          onRecorded(new File([blob], `recording-${Date.now()}.${extension}`, { type: type.split(';')[0] }));
          setPhase('idle');
          setSeconds(0);
          setStatus('تم إنهاء التسجيل. سيُرفع عند الحفظ.');
          return;
        }
        void save(blob, type);
      };
      recorderRef.current = recorder;
      recorder.start(1000);
      startTimer();
      setPhase('recording');
    } catch (err) {
      stopTracks();
      setPhase('error');
      setError(describeError(err));
    }
  }

  function stop() {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    setPhase('saving');
    setStatus('جارٍ إنهاء التسجيل...');
    recorder.stop();
  }

  function cancel() {
    cancelledRef.current = true;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else {
      stopTracks();
      setPhase('idle');
      setSeconds(0);
    }
  }

  async function save(blob: Blob, mime: string, existingMemoryId: string | null = null) {
    setPhase('saving');
    setError('');
    setStatus('جارٍ حفظ الذكرى...');
    let memoryId = existingMemoryId;
    let memory: Memory | null = null;
    try {
      if (!memoryId) {
        const now = new Date();
        const created = await api.post<{ memory: Memory }>('/api/memories', {
          title: `تسجيل صوتي — ${now.toLocaleDateString('ar-EG')} ${now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`,
          content: '',
          kind: 'audio',
          category: defaultCategory,
          occurredAt: now.toISOString(),
          occurredPrecision: 'day',
          tags: ['تسجيل'],
        });
        memory = created.memory;
        memoryId = created.memory.id;
      }
      setStatus('جارٍ رفع التسجيل...');
      const extension = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
      const file = new File([blob], `recording-${Date.now()}.${extension}`, { type: mime.split(';')[0] });
      await api.upload(`/api/memories/${memoryId}/attachments`, file);
      setStatus('جارٍ بدء التفريغ...');
      try {
        await api.post('/api/jobs/drain');
      } catch {
        // the cron worker will pick the job up; the recording is already saved
      }
      setRetryBlob(null);
      if (!memory) {
        const detail = await api.get<{ memory: Memory }>(`/api/memories/${memoryId}`);
        memory = detail.memory;
      }
      setStatus('تم الحفظ. التفريغ يعمل في الخلفية.');
      setPhase('idle');
      setSeconds(0);
      onSaved?.(memory);
    } catch (err) {
      setRetryBlob({ blob, memoryId: memoryId ?? null, mime });
      setPhase('error');
      setError(`${describeError(err)} التسجيل محفوظ مؤقتًا ويمكنك إعادة المحاولة.`);
    }
  }

  const recording = phase === 'recording';
  const busy = phase === 'saving' || phase === 'starting';

  return (
    <div className="recorder">
      <div className={`recorder-orb ${recording ? 'live' : ''}`}>
        {recording ? <Circle size={12} className="rec-dot" /> : <Mic size={26} />}
        <span className="recorder-time" dir="ltr">{clock(seconds)}</span>
      </div>

      {recording && <p className="recorder-hint">جارٍ التسجيل... اضغط إيقاف عند الانتهاء</p>}
      {!recording && !busy && phase !== 'error' && <p className="recorder-hint">اضغط زر التسجيل واتكلم. الملف يُرفع ويُفرَّغ تلقائيًا.</p>}
      {busy && <p className="recorder-hint">{status || 'جارٍ التحضير...'}</p>}

      {error && (
        <div className="form-error recorder-error" role="alert">
          <AlertCircle size={15} /> {error}
        </div>
      )}

      <div className="recorder-actions">
        {!recording && (
          <button className="primary" onClick={() => void start()} disabled={busy}>
            {retryBlob ? <RotateCcw size={17} /> : <Mic size={17} />}
            {retryBlob ? 'إعادة المحاولة' : phase === 'error' ? 'تسجيل جديد' : 'بدء التسجيل'}
          </button>
        )}
        {recording && (
          <button className="danger" onClick={stop}><Square size={16} /> إيقاف وحفظ</button>
        )}
        {recording && (
          <button className="secondary" onClick={cancel}><X size={16} /> إلغاء</button>
        )}
        {!recording && (
          <button className="secondary" onClick={onClose} disabled={busy}><X size={16} /> إغلاق</button>
        )}
      </div>

      {retryBlob && !recording && (
        <button
          className="secondary"
          onClick={() => void save(retryBlob.blob, retryBlob.mime, retryBlob.memoryId)}
          disabled={busy}
        >
          <Check size={16} /> رفع التسجيل المحفوظ الآن
        </button>
      )}
    </div>
  );
}
