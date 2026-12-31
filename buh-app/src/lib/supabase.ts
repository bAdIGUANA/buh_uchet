import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/** Проверка конфигурации Supabase. Возвращает текст ошибки для экрана конфигурации или null. */
export function getSupabaseConfigError(
  url: string | undefined = import.meta.env.VITE_SUPABASE_URL,
  key: string | undefined = import.meta.env.VITE_SUPABASE_ANON_KEY,
): string | null {
  const u = (url ?? '').trim();
  const k = (key ?? '').trim();
  if (!u && !k) {
    return 'Не заданы переменные окружения VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY.';
  }
  if (!u) return 'Не задана переменная окружения VITE_SUPABASE_URL.';
  if (!k) return 'Не задана переменная окружения VITE_SUPABASE_ANON_KEY.';
  if (u.includes('your-project-ref') || k === 'your-anon-public-key') {
    return 'В настройках указаны значения-заглушки из .env.example. Впишите URL и anon key вашего проекта Supabase.';
  }
  let parsed: URL;
  try {
    parsed = new URL(u);
  } catch {
    return 'VITE_SUPABASE_URL не является корректным URL (ожидается https://<project>.supabase.co).';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return 'VITE_SUPABASE_URL должен начинаться с https://';
  }
  if (k.length < 20) {
    return 'VITE_SUPABASE_ANON_KEY выглядит неполным. Скопируйте anon public key из настроек Supabase.';
  }
  return null;
}

/** Текст ошибки конфигурации или null, если всё задано. */
export const supabaseConfigError: string | null = getSupabaseConfigError();

/**
 * Клиент Supabase. null, если не заданы VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY —
 * приложение в этом случае показывает экран конфигурации, а не падает.
 */
export const supabase: SupabaseClient | null = supabaseConfigError
  ? null
  : createClient(import.meta.env.VITE_SUPABASE_URL!.trim(), import.meta.env.VITE_SUPABASE_ANON_KEY!.trim(), {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // true: ссылка подтверждения email (#access_token=...) автоматически создаёт сессию,
        // App получает её через onAuthStateChange (BUG-M3).
        detectSessionInUrl: true,
      },
    });

export function requireSupabase(): SupabaseClient {
  if (!supabase) {
    throw new Error(supabaseConfigError ?? 'Supabase не настроен');
  }
  return supabase;
}
