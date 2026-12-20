import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, HardDriveDownload, Laptop, LogOut, Plus, ShieldCheck, Trash2, Upload, X } from 'lucide-react';
import { api, ApiError, formatDateTime } from '../api';
import type { Device, Invite, Job } from '../types';
import { Loading, Pill } from '../components/ui';

interface AuditEvent {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  createdAt: string;
}

export function SettingsPage({ onLogout, theme, onTheme }: { onLogout: () => void; theme: 'dark' | 'light'; onTheme: (theme: 'dark' | 'light') => void }) {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [currentDevice, setCurrentDevice] = useState('');
  const [newInvite, setNewInvite] = useState<{ code: string; expiresAt: string } | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [wipeText, setWipeText] = useState('');
  const [includeFiles, setIncludeFiles] = useState(true);
  const importRef = useRef<HTMLInputElement>(null);

  async function load() {
    try {
      const [deviceData, jobData, auditData] = await Promise.all([
        api.get<{ devices: Device[]; invites: Invite[]; currentDeviceId: string }>('/api/devices'),
        api.get<{ jobs: Job[] }>('/api/jobs'),
        api.get<{ events: AuditEvent[] }>('/api/audit?limit=30'),
      ]);
      setDevices(deviceData.devices);
      setInvites(deviceData.invites);
      setCurrentDevice(deviceData.currentDeviceId);
      setJobs(jobData.jobs);
      setAudit(auditData.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطأ');
    }
  }

  useEffect(() => { void load(); }, []);

  async function createInvite() {
    try {
      const result = await api.post<{ code: string; expiresAt: string }>('/api/devices/invites');
      setNewInvite(result);
      setNotice('أنشئ رابط جهاز جديد. صالح لمدة ساعة ولمرة واحدة.');
      await load();
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'تعذر إنشاء الرابط');
    }
  }

  async function revoke(id: string) {
    if (!window.confirm('إلغاء هذا الجهاز؟ سيتوقف عن الوصول فورًا.')) return;
    await api.del(`/api/devices/${id}`);
    await load();
    setNotice('تم إلغاء الجهاز');
  }

  async function exportBackup() {
    try {
      const data = await api.get<unknown>(`/api/backup/export${includeFiles ? '?files=1' : ''}`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `digital-memory-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setNotice('تم إنشاء النسخة الاحتياطية');
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'تعذر التصدير');
    }
  }

  async function importBackup(file: File) {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const result = await api.post<{ report: { created: number; updated: number; skipped: number; files: number; errors: string[] } }>('/api/backup/import', parsed);
      setNotice(`استيراد: ${result.report.created} جديد، ${result.report.updated} محدث، ${result.report.files} ملف، ${result.report.errors.length} خطأ`);
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'تعذر الاستيراد');
    }
  }

  async function wipe() {
    if (wipeText !== 'حذف كل البيانات') {
      setNotice('اكتب العبارة المطلوبة للتأكيد');
      return;
    }
    try {
      await api.post('/api/account/wipe', { confirm: wipeText });
      setWipeText('');
      setNotice('تم حذف كل البيانات');
      await load();
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'تعذر الحذف');
    }
  }

  if (!devices) return <Loading />;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>الإعدادات والخصوصية</h1>
          <p>الأجهزة، النسخ الاحتياطي، سجل العمليات، والمظهر.</p>
        </div>
      </header>
      {error && <div className="panel error-panel">{error}</div>}
      {notice && <div className="notice">{notice}</div>}

      <GooglePhotosPanel />

      <div className="panel">
        <div className="panel-head">
          <h2><Laptop size={16} /> الأجهزة والتسجيل</h2>
          <button className="primary" onClick={() => void createInvite()}><Plus size={15} /> رابط جهاز جديد</button>
        </div>
        <p className="muted">التسجيل بدون كلمة مرور. الرابط صالح لمدة ساعة ولمرة واحدة فقط.</p>
        {newInvite && (
          <div className="invite-box">
            <code dir="ltr">{newInvite.code}</code>
            <button className="secondary" onClick={() => { void navigator.clipboard.writeText(newInvite.code); setNotice('تم نسخ الرابط'); }}><Copy size={15} /> نسخ</button>
            <button className="icon-btn" onClick={() => setNewInvite(null)} aria-label="إغلاق"><X size={15} /></button>
            <small>ينتهي: {formatDateTime(newInvite.expiresAt)}</small>
          </div>
        )}
        <ul className="device-list">
          {devices.map((device) => (
            <li key={device.id}>
              <div>
                <b>{device.label}</b>
                <small>أضيف: {formatDateTime(device.createdAt)}</small>
              </div>
              {device.id === currentDevice ? <Pill tone="ok">هذا الجهاز</Pill> : device.revokedAt ? <Pill tone="bad">ملغى</Pill> : (
                <button className="secondary" onClick={() => void revoke(device.id)}>إلغاء</button>
              )}
            </li>
          ))}
        </ul>
        {invites.length > 0 && (
          <div className="invite-list">
            <span>الروابط:</span>
            {invites.map((invite) => (
              <Pill key={invite.id} tone={invite.state === 'valid' ? 'ok' : 'muted'}>{invite.state === 'valid' ? 'صالح' : invite.state === 'used' ? 'مستخدم' : 'منتهٍ'} · {formatDateTime(invite.createdAt)}</Pill>
            ))}
          </div>
        )}
        <div className="row-actions">
          <button className="danger" onClick={onLogout}><LogOut size={15} /> إخراج هذا الجهاز</button>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head"><h2><HardDriveDownload size={16} /> النسخ الاحتياطي والاستعادة</h2></div>
        <label className="check"><input type="checkbox" checked={includeFiles} onChange={(event) => setIncludeFiles(event.target.checked)} /> تضمين الملفات في التصدير (حتى 40 ميجابايت)</label>
        <div className="row-actions">
          <button className="secondary" onClick={() => void exportBackup()}><Download size={15} /> تصدير نسخة</button>
          <button className="secondary" onClick={() => importRef.current?.click()}><Upload size={15} /> استيراد نسخة</button>
          <input ref={importRef} hidden type="file" accept="application/json,.json" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importBackup(file); event.currentTarget.value = ''; }} />
        </div>
        <p className="muted">الاستيراد لا يكرر السجلات: كل ذكرى تُطابق بمعرّفها الأصلي.</p>
      </div>

      <div className="panel">
        <div className="panel-head"><h2><ShieldCheck size={16} /> الخصوصية</h2></div>
        <ul className="privacy-list">
          <li>كل السجلات مرتبطة بمالكها، وكل طلب يتحقق من الجلسة والجهاز على الخادم.</li>
          <li>الملفات خاصة ولا تُقدَّم إلا برابط موقّع مؤقت أو بجلسة صالحة.</li>
          <li>التفريغ والتضمين واستخراج الكيانات تتم عبر Workers AI داخل حساب Cloudflare نفسه، ولا تُرسل إلى مزود خارجي.</li>
          <li>لا تُعدّل الكيانات أو الملخصات المحتوى الأصلي؛ هي طبقة إضافية قابلة للحذف.</li>
        </ul>
        <div className="wipe-box">
          <span>حذف كل البيانات نهائيًا:</span>
          <input className="field" value={wipeText} onChange={(event) => setWipeText(event.target.value)} placeholder="اكتب: حذف كل البيانات" />
          <button className="danger" onClick={() => void wipe()}><Trash2 size={15} /> حذف</button>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head"><h2>المظهر</h2></div>
        <div className="tabs">
          <button className={theme === 'dark' ? 'active' : ''} onClick={() => onTheme('dark')}>داكن</button>
          <button className={theme === 'light' ? 'active' : ''} onClick={() => onTheme('light')}>فاتح</button>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head"><h2>مهام المعالجة</h2></div>
        {jobs.length === 0 && <p className="muted">لا مهام.</p>}
        <ul className="job-list">
          {jobs.slice(0, 12).map((job) => (
            <li key={job.id}>
              <Pill tone={job.status === 'done' ? 'ok' : job.status === 'failed' ? 'bad' : 'muted'}>{job.status}</Pill>
              <span>{job.type}</span>
              <small>{job.attempts}/{job.maxAttempts} · {formatDateTime(job.updatedAt)}</small>
              {job.lastError && <small className="bad-text">{job.lastError}</small>}
            </li>
          ))}
        </ul>
      </div>

      <div className="panel">
        <div className="panel-head"><h2>سجل العمليات</h2></div>
        <ul className="audit-list">
          {audit.map((event) => (
            <li key={event.id}><Check size={13} /><span>{event.action}</span><small>{event.targetType} · {formatDateTime(event.createdAt)}</small></li>
          ))}
        </ul>
      </div>
    </div>
  );
}

interface GoogleAccount {
  id: string;
  email: string;
  name: string | null;
  status: string;
  lastError: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  needsPickerScope?: boolean;
}

const GOOGLE_RESULTS: Record<string, string> = {
  connected: 'تم ربط حساب Google.',
  denied: 'لم توافق على الوصول، لم يتم ربط أي حساب.',
  invalid_state: 'انتهت صلاحية طلب الربط. ابدأ من جديد.',
  missing_code: 'لم يصل رمز التفويض من Google. ابدأ من جديد.',
  google_not_configured: 'ربط Google غير مهيأ على الخادم.',
  google_exchange_failed: 'تعذر إتمام الربط مع Google.',
  google_userinfo_failed: 'تعذر قراءة حساب Google.',
  exchange_failed: 'تعذر إتمام الربط مع Google.',
};

function GooglePhotosPanel() {
  const [configured, setConfigured] = useState(true);
  const [accounts, setAccounts] = useState<GoogleAccount[]>([]);
  const [sessions, setSessions] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  async function load() {
    try {
      const data = await api.get<{ configured: boolean; accounts: GoogleAccount[] }>('/api/google/accounts');
      setConfigured(data.configured);
      setAccounts(data.accounts);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تحميل حسابات Google');
    }
  }

  useEffect(() => {
    void load();
    const query = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : '';
    const result = new URLSearchParams(query).get('google');
    if (result) {
      const message = GOOGLE_RESULTS[result] ?? 'انتهت عملية الربط.';
      if (result === 'connected') setNote(message);
      else setError(message);
    }
  }, []);

  async function connect() {
    setBusy('connect');
    setError('');
    try {
      const { url } = await api.post<{ url: string }>('/api/google/connect');
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر بدء الربط');
      setBusy('');
    }
  }

  async function startPicker(accountId: string) {
    setBusy(`picker:${accountId}`);
    setError('');
    try {
      const created = await api.post<{ id: string; pickerUri: string }>(`/api/google/accounts/${accountId}/picker`);
      setSessions((current) => ({ ...current, [accountId]: created.id }));
      if (created.pickerUri) window.open(created.pickerUri, '_blank', 'noopener');
      setNote('اختر الصور والفيديو في صفحة Google. سيتحوّل الزر إلى جاهز بمجرد أن تؤكد اختيارك هناك.');
      void pollPicked(accountId, created.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر بدء الاختيار');
    } finally {
      setBusy('');
    }
  }

  async function pollPicked(accountId: string, sessionId: string) {
    for (let attempt = 0; attempt < 240; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      try {
        const state = await api.get<{ ready: boolean }>(`/api/google/accounts/${accountId}/picker/${sessionId}`);
        if (state.ready) {
          setPicked((current) => ({ ...current, [accountId]: true }));
          setNote('تم تأكيد الاختيار في Google. اضغط استيراد.');
          return;
        }
      } catch {
        return;
      }
    }
  }

  async function runImport(accountId: string) {
    const sessionId = sessions[accountId];
    if (!sessionId) {
      setError('ابدأ الاختيار في Google أولًا.');
      return;
    }
    setBusy(`import:${accountId}`);
    setError('');
    try {
      const started = await api.post<{ runId: string }>(`/api/google/accounts/${accountId}/import`, { sessionId });
      setNote('جارٍ الاستيراد...');
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const data = await api.get<{ run: { status: string; items_seen: number; items_imported: number; items_duplicate: number; items_failed: number; last_error: string | null } }>(
          `/api/google/runs/${started.runId}`,
        );
        const run = data.run;
        setNote(`الاستيراد: ${run.items_imported} جديد، ${run.items_duplicate} مكرر، ${run.items_failed} فشل، من ${run.items_seen}.`);
        if (run.status !== 'running') {
          setNote(`انتهى الاستيراد: ${run.items_imported} جديد، ${run.items_duplicate} مكرر، ${run.items_failed} فشل، من ${run.items_seen}.${run.last_error ? ` آخر خطأ: ${run.last_error}` : ''}`);
          break;
        }
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر الاستيراد');
    } finally {
      setBusy('');
    }
  }

  async function reconnect(accountId: string) {
    setBusy(`reconnect:${accountId}`);
    setError('');
    try {
      await api.del(`/api/google/accounts/${accountId}`);
      const { url } = await api.post<{ url: string }>('/api/google/connect');
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إعادة الربط');
      setBusy('');
    }
  }

  async function revoke(accountId: string) {
    if (!window.confirm('إلغاء ربط هذا الحساب؟ الملفات المستوردة تبقى كما هي.')) return;
    setBusy(`revoke:${accountId}`);
    try {
      await api.del(`/api/google/accounts/${accountId}`);
      setNote('تم إلغاء الربط. الملفات المستوردة لم تُمس.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إلغاء الربط');
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="panel">
      <div className="panel-head">
        <h2><HardDriveDownload size={16} /> Google Photos</h2>
        <button className="primary" onClick={() => void connect()} disabled={!configured || busy === 'connect'}>
          <Plus size={15} /> {busy === 'connect' ? 'جارٍ التحويل...' : 'ربط حساب Google'}
        </button>
      </div>
      <p className="muted">الاستيراد يستخدم واجهة Google الرسمية، وينزل الملف الأصلي ويحفظه كمرفق على ذكرى. لا تُحفظ نسخة على خوادم وسيطة.</p>
      {!configured && <p className="muted">الربط غير مهيأ على الخادم بعد.</p>}
      {error && <div className="form-error" role="alert">{error}</div>}
      {note && <div className="notice">{note}</div>}
      {accounts.length === 0 && <p className="muted">لا يوجد حساب Google مرتبط.</p>}
      {accounts.map((account) => (
        <div className="attachment" key={account.id}>
          <div className="attachment-head">
            <span className="type-icon document">G</span>
            <div>
              <b dir="ltr">{account.email}</b>
              <small>{account.status === 'revoked' ? 'ملغي' : account.status === 'error' ? 'خطأ' : 'مرتبط'} · آخر استخدام: {account.lastUsedAt ? formatDateTime(account.lastUsedAt) : 'لم يُستخدم'}</small>
            </div>
            <div className="row-actions">
              {account.needsPickerScope && (
                <button className="primary" onClick={() => void reconnect(account.id)} disabled={busy === `reconnect:${account.id}`}>
                  {busy === `reconnect:${account.id}` ? 'جارٍ التحويل...' : 'إعادة الربط لإذن الصور'}
                </button>
              )}
              {account.status !== 'revoked' && !account.needsPickerScope && (
                <>
                  <button className="secondary" onClick={() => void startPicker(account.id)} disabled={busy === `picker:${account.id}`}>
                    {busy === `picker:${account.id}` ? 'جارٍ الفتح...' : 'اختيار صور'}
                  </button>
                  <button className="secondary" onClick={() => void runImport(account.id)} disabled={!sessions[account.id] || busy === `import:${account.id}`} data-picked={picked[account.id] ? '1' : '0'}>
                    {busy === `import:${account.id}` ? 'جارٍ الاستيراد...' : 'استيراد'}
                  </button>
                  <button className="secondary" onClick={() => void revoke(account.id)} aria-label="إلغاء الربط"><Trash2 size={15} /></button>
                </>
              )}
            </div>
          </div>
          {account.needsPickerScope && (
            <small className="muted">هذا الحساب مربوط بدون إذن صور Google. اضغط «إعادة الربط لإذن الصور» ثم وافق على الإذن.</small>
          )}
          {account.lastError && <small className="muted">{account.lastError}</small>}
        </div>
      ))}
    </div>
  );
}
