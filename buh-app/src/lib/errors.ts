const TRANSLATIONS: [RegExp, string][] = [
  [/invalid login credentials/i, 'Неверный email или пароль'],
  [/email not confirmed/i, 'Почта ещё не подтверждена. Перейдите по ссылке из письма или зарегистрируйтесь заново.'],
  [/user already registered|user already exists|already been registered/i, 'Пользователь с таким email уже зарегистрирован. Войдите.'],
  [/password should be at least|password.*at least.*characters/i, 'Пароль должен быть не короче 6 символов'],
  [/unable to validate email|invalid email|email address.*invalid/i, 'Проверьте правильность email'],
  [/rate limit|too many requests|over_email_send_rate_limit|only request this after/i, 'Слишком много попыток. Подождите немного и повторите.'],
  [/signups not allowed|signup is disabled/i, 'Регистрация временно отключена'],
  [/failed to fetch|networkerror|network request failed|load failed|fetch failed/i, 'Нет связи с сервером. Проверьте подключение к интернету и повторите.'],
  [/duplicate key|unique constraint/i, 'Такая запись уже существует'],
];

/** Понятный русский текст ошибки для пользователя. Русские сообщения сервера показываем как есть. */
export function friendlyError(error: unknown, fallback = 'Не удалось выполнить действие. Попробуйте ещё раз.'): string {
  let message = '';
  if (typeof error === 'string') message = error;
  else if (error && typeof error === 'object' && 'message' in error) {
    const m = (error as { message?: unknown }).message;
    if (typeof m === 'string') message = m;
  }
  message = message.trim();
  if (!message) return fallback;
  for (const [re, text] of TRANSLATIONS) {
    if (re.test(message)) return text;
  }
  if (/[а-яё]/i.test(message)) return message;
  return fallback;
}

export function isEmailValid(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}
