import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, HardDriveDownload, Laptop, LogOut, Plus, ShieldCheck, Trash2, Upload, X } from 'lucide-react';
import { api, ApiError, formatBytes, formatDateTime } from '../api';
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
  const [mode, setMode] = useState<'archive' | 'dedupe'>('dedupe');
  const [report, setReport] = useState<DedupeReport | null>(null);
  const [reportBusy, setReportBusy] = useState('');

  async function loadReport() {
    try {
      setReport(await api.get<DedupeReport>('/api/dedupe/report'));
    } catch {
      setReport(null);
    }
  }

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
    void loadReport();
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
    const account = accounts.find((item) => item.id === accountId);
    if (account?.needsPickerScope) {
      setError('الحساب ده محتاج إذن الصور. اضغط «إعادة الربط لإذن الصور» ووافق على الإذن، وبعدها «اختيار صور».');
      return;
    }
    setBusy(`picker:${accountId}`);
    setError('');
    try {
      const created = await api.post<{ id: string; pickerUri: string }>(`/api/google/accounts/${accountId}/picker`);
      setSessions((current) => ({ ...current, [accountId]: created.id }));
      if (created.pickerUri) window.open(created.pickerUri, '_blank', 'noopener');
      setNote('اختر الصور والفيديو في صفحة Google. سيتحوّل الزر إلى جاهز بمجرد أن تؤكد اختيارك هناك.');
      void pollPicked(accountId, created.id);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'google_scope_missing') {
        setError('الحساب ده محتاج إذن الصور. اضغط «إعادة الربط لإذن الصور» ووافق على الإذن.');
        await load();
      } else {
        setError(err instanceof ApiError ? err.message : 'تعذر بدء الاختيار');
      }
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
      const started = await api.post<{ runId: string }>(`/api/google/accounts/${accountId}/import`, { sessionId, mode });
      setNote(mode === 'dedupe' ? 'جارٍ فحص الصور (بدون تنزيل نسخة)...' : 'جارٍ الاستيراد...');
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const data = await api.get<{ run: { status: string; items_seen: number; items_imported: number; items_duplicate: number; items_failed: number; last_error: string | null } }>(
          `/api/google/runs/${started.runId}`,
        );
        const run = data.run;
        setNote(`الاستيراد: ${run.items_imported} جديد، ${run.items_duplicate} مكرر، ${run.items_failed} فشل، من ${run.items_seen}.`);
        if (run.status !== 'running') {
          const head = mode === 'dedupe' ? 'انتهى الفحص' : 'انتهى الاستيراد';
          setNote(`${head}: ${run.items_imported} جديد، ${run.items_duplicate} مكرر، ${run.items_failed} فشل، من ${run.items_seen}.${run.last_error ? ` آخر خطأ: ${run.last_error}` : ''}`);
          break;
        }
      }
      await load();
      if (mode === 'dedupe') await rebuildGroups();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر الاستيراد');
    } finally {
      setBusy('');
    }
  }

  async function rebuildGroups() {
    setReportBusy('rebuild');
    setError('');
    try {
      await api.post('/api/dedupe/rebuild');
      await loadReport();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تحديث فحص التكرار');
    } finally {
      setReportBusy('');
    }
  }

  async function downloadCsv() {
    setReportBusy('csv');
    setError('');
    try {
      const response = await fetch('/api/dedupe/groups.csv', { headers: { 'x-dm-client': '1' }, credentials: 'same-origin' });
      if (!response.ok) throw new Error('csv');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'duplicate-groups.csv';
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('تعذر تنزيل ملف CSV');
    } finally {
      setReportBusy('');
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
      <p className="muted">الاستيراد يستخدم واجهة Google الرسمية. «فحص التكرار» يقرأ الملف من Google ويحفظ بياناته فقط (البصمة والمقاس وتاريخ التصوير والحساب) بدون تنزيل نسخة ثانية، و«أرشفة كاملة» ينزّل الملف ويحفظه كمرفق على ذكرى.</p>
      <div className="tabs" role="group" aria-label="طريقة الاستيراد">
        <button type="button" className={mode === 'dedupe' ? 'active' : ''} onClick={() => setMode('dedupe')} aria-pressed={mode === 'dedupe'}>
          فحص التكرار (بدون تنزيل)
        </button>
        <button type="button" className={mode === 'archive' ? 'active' : ''} onClick={() => setMode('archive')} aria-pressed={mode === 'archive'}>
          أرشفة كاملة
        </button>
      </div>
      <p className="muted">
        {mode === 'dedupe'
          ? 'كل جلسة اختيار في Google تسمح بـ 2000 عنصر. لو مكتبتك أكبر، كرّر «اختيار صور» ثم «فحص» — لن يُحسب أي ملف مرتين.'
          : 'سيتم تنزيل كل عنصر وحفظه. استخدم هذا الوضع فقط للملفات التي تريد الاحتفاظ بها فعليًا.'}
      </p>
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
      <div className="panel-head" style={{ marginTop: 18 }}>
        <h2><Copy size={16} /> فحص التكرار</h2>
        <div className="row-actions">
          <button className="secondary" onClick={() => void rebuildGroups()} disabled={reportBusy === 'rebuild'}>
            {reportBusy === 'rebuild' ? 'جارٍ الفحص...' : 'تحديث الفحص'}
          </button>
          <button className="secondary" onClick={() => void downloadCsv()} disabled={reportBusy === 'csv' || !report || report.totals.groups === 0}>
            <Download size={15} /> تنزيل CSV
          </button>
        </div>
      </div>
      {!report && <p className="muted">لا توجد بيانات فحص بعد.</p>}
      {report && (
        <>
          <div className="attachment">
            <div className="attachment-head">
              <div>
                <b>{report.totals.items.toLocaleString('ar-EG')} عنصر مفهرس</b>
                <small>
                  {report.totals.groups.toLocaleString('ar-EG')} مجموعة مكررة · {report.totals.groupedItems.toLocaleString('ar-EG')} عنصر داخل مجموعات · يمكن توفير {formatBytes(report.totals.reclaimableBytes)}
                </small>
              </div>
              <Pill tone={report.totals.groups > 0 ? 'warn' : 'ok'}>{report.totals.groups > 0 ? 'يوجد تكرار' : 'لا تكرار'}</Pill>
            </div>
          </div>
          <table className="dedupe-table">
            <thead>
              <tr><th>الحساب</th><th>عناصر</th><th>الحجم</th><th>داخل مجموعات</th><th>قابل للحذف</th></tr>
            </thead>
            <tbody>
              {report.accounts.map((account) => (
                <tr key={account.accountId ?? account.email ?? 'unknown'}>
                  <td dir="ltr">{account.email ?? 'غير معروف'}</td>
                  <td>{account.items.toLocaleString('ar-EG')}</td>
                  <td>{formatBytes(account.bytes)}</td>
                  <td>{account.inGroups.toLocaleString('ar-EG')}</td>
                  <td>{formatBytes(account.reclaimableBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {report.groups.length === 0 && (
            <p className="muted">
              {report.accounts.filter((account) => account.items > 0).length <= 1
                ? 'مفيش تكرار ظاهر، لكن المقارنة لسه على حساب واحد بس. اربط باقي الحسابات واعمل «فحص» لكل واحد، وبعدها «تحديث الفحص» — التكرار بيظهر لما يبقى فيه أكتر من حساب مفهرس.'
                : 'لم يُعثر على تكرار بين الملفات المفهرسة في كل الحسابات.'}
            </p>
          )}
          {report.groups.slice(0, 40).map((group) => (
            <div className="attachment" key={group.id}>
              <div className="attachment-head">
                <div>
                  <b>{group.kind === 'exact' ? 'ملف متطابق تماماً' : 'تشابه محتمل'}</b>
                  <small>
                    ثقة {Math.round(group.confidence * 100)}% · {group.item_count} نسخة · {formatBytes(group.total_bytes)} · يمكن توفير {formatBytes(group.reclaimable_bytes)}
                  </small>
                </div>
                <Pill tone={group.kind === 'exact' ? 'warn' : 'ok'}>{group.kind === 'exact' ? 'مؤكد' : 'يحتاج مراجعة'}</Pill>
              </div>
              {group.items.map((item) => (
                <div key={String(item.item_key)} className="dedupe-item">
                  <span className={`pill ${item.is_survivor ? 'ok' : ''}`}>{item.is_survivor ? 'احتفظ' : 'مرشح للحذف'}</span>
                  <span dir="ltr">{String(item.filename ?? '—')}</span>
                  <small dir="ltr">{String(item.account_email ?? '—')}</small>
                  <small dir="ltr">{item.width && item.height ? `${item.width}×${item.height}` : '—'} · {formatBytes(Number(item.size ?? 0))}</small>
                </div>
              ))}
              <small className="muted">{group.survivor_reason}</small>
            </div>
          ))}
          {report.groups.length > 40 && <p className="muted">يُعرض أول 40 مجموعة من {report.groups.length}. نزّل CSV لبقيتها.</p>}
          <p className="muted">هذا تقرير فقط: لا يحذف أي شيء من حسابك ولا من Google. الحذف يدوي بقرارك.</p>
        </>
      )}
    </div>
  );
}

interface DedupeGroupItem {
  item_key: string;
  account_email: string | null;
  filename: string | null;
  width: number | null;
  height: number | null;
  size: number;
  captured_at: string | null;
  is_survivor: number;
}

interface DedupeGroup {
  id: string;
  kind: string;
  confidence: number;
  item_count: number;
  total_bytes: number;
  reclaimable_bytes: number;
  survivor_reason: string | null;
  items: DedupeGroupItem[];
}

interface DedupeReport {
  totals: { items: number; bytes: number; groups: number; groupedItems: number; reclaimableBytes: number };
  accounts: Array<{ accountId: string | null; email: string | null; items: number; bytes: number; inGroups: number; reclaimableBytes: number }>;
  groups: DedupeGroup[];
}
