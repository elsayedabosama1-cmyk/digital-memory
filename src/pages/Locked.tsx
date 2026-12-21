import { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';

const ERRORS: Record<string, string> = {
  denied: 'لم توافق على الدخول بحساب Google.',
  invalid_state: 'انتهت صلاحية طلب الدخول. ابدأ من جديد.',
  email_not_allowed: 'هذا الحساب غير مسموح له بالدخول إلى هذه الذاكرة.',
  email_unverified: 'بريد حساب Google غير موثّق.',
  missing_id_token: 'لم يصل رمز الدخول من Google. ابدأ من جديد.',
  google_not_configured: 'تسجيل الدخول بGoogle غير مهيأ على الخادم.',
  owner_email_missing: 'لم يُضبط بريد المالك على الخادم.',
};

export function Locked({ enrolled: _enrolled, onEnrolled: _onEnrolled }: { enrolled: boolean; onEnrolled: () => void }) {
  const [error, setError] = useState('');

  useEffect(() => {
    const query = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : '';
    const code = new URLSearchParams(query).get('error');
    if (code) setError(ERRORS[code] ?? 'تعذر إتمام الدخول. أعد المحاولة.');
  }, []);

  return (
    <div className="locked">
      <div className="locked-card">
        <div className="locked-icon"><Lock size={26} /></div>
        <h1>الذاكرة الرقمية</h1>
        <p>ادخل بحساب Google الخاص بك. لا كلمات مرور ولا أكواد — والحساب المسموح له هو حسابك أنت فقط.</p>
        {error && <div className="form-error" role="alert">{error}</div>}
        <a className="button primary" href="/api/auth/google/start" style={{ display: 'inline-flex', justifyContent: 'center' }}>
          الدخول بحساب Google
        </a>
        <small className="muted">الجلسة تبقى محفوظة على هذا الجهاز، ويمكنك الخروج من الإعدادات في أي وقت.</small>
      </div>
    </div>
  );
}
