import { useState } from 'react';
import { KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../api';

export function Locked({ enrolled, onEnrolled }: { enrolled: boolean; onEnrolled: () => void }) {
  const [code, setCode] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.post('/api/enroll', { code: code.trim(), label: label.trim() || 'هذا الجهاز' });
      onEnrolled();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تسجيل الجهاز');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="locked">
      <form className="locked-card" onSubmit={submit}>
        <div className="locked-icon"><Lock size={26} /></div>
        <h1>الذاكرة الرقمية مقفولة</h1>
        <p>
          {enrolled
            ? 'هذا الجهاز غير مسجل. الصق كود التسجيل أو رابط الجهاز الذي أنشأته من إعدادات تطبيق على جهاز مسجل.'
            : 'هذه أول مرة. الصق كود الاسترجاع لتسجيل جهازك الأول.'}
        </p>
        <label htmlFor="code">كود التسجيل</label>
        <input
          id="code"
          className="field"
          dir="ltr"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="الصق الكود هنا"
          autoComplete="off"
          required
        />
        <label htmlFor="label">اسم الجهاز (اختياري)</label>
        <input
          id="label"
          className="field"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="مثال: موبايل Elsayed"
        />
        {error && <div className="form-error" role="alert">{error}</div>}
        <button className="primary full" type="submit" disabled={busy || !code.trim()}>
          <KeyRound size={17} /> {busy ? 'جارٍ التحقق...' : 'تسجيل هذا الجهاز'}
        </button>
        <div className="locked-foot">
          <ShieldCheck size={15} />
          <span>لا كلمات مرور. كل طلب يُتحقق من الجهاز والجلسة على الخادم.</span>
        </div>
      </form>
    </div>
  );
}
