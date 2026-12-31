import type { Session } from '@supabase/supabase-js';
import { requireSupabase } from './supabase';
import type {
  Account,
  AccountKind,
  Category,
  Currency,
  Family,
  FamilyContext,
  FamilyMember,
  RateSource,
  Transaction,
  TransactionInsert,
  TransactionUpdate,
  TxType,
} from './types';

/** Размер страницы выборки операций (лимит Supabase/PostgREST по умолчанию — 1000 строк). */
export const TX_PAGE_SIZE = 1000;
/** Предохранитель пагинации: больше не загружаем, чтобы не повесить вкладку; в UI показывается предупреждение. */
export const TX_LOAD_CAP = 50_000;
const IMPORT_CHUNK = 500;

// ---------- Аутентификация ----------

export async function signInWithEmail(email: string, password: string): Promise<Session> {
  const { data, error } = await requireSupabase().auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw error;
  if (!data.session) throw new Error('Не удалось войти. Попробуйте ещё раз.');
  return data.session;
}

/**
 * Куда Supabase отправит пользователя после подтверждения email.
 * Vite base у нас относительный ('./'), поэтому разворачиваем его относительно текущего URL
 * страницы (подпапка GitHub Pages сохраняется), гарантируя завершающий слэш.
 */
export function resolveEmailRedirectTo(
  baseUrl: string | undefined = import.meta.env.BASE_URL,
  locationHref: string = typeof window !== 'undefined' ? window.location.href : '',
): string {
  const base = (baseUrl ?? '').trim() || './';
  if (!locationHref) {
    if (/^https?:\/\//i.test(base)) return base.endsWith('/') ? base : `${base}/`;
    return base.startsWith('/') ? (base.endsWith('/') ? base : `${base}/`) : '/';
  }
  const url = new URL(base, locationHref);
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  url.search = '';
  url.hash = '';
  return url.href;
}

export async function signUpWithEmail(
  email: string,
  password: string,
): Promise<{ session: Session | null; needsEmailConfirmation: boolean }> {
  const { data, error } = await requireSupabase().auth.signUp({
    email: email.trim(),
    password,
    options: { emailRedirectTo: resolveEmailRedirectTo() },
  });
  if (error) throw error;
  return { session: data.session ?? null, needsEmailConfirmation: !data.session };
}

export async function signOut(): Promise<void> {
  const { error } = await requireSupabase().auth.signOut();
  if (error) throw error;
}

export async function getCurrentSession(): Promise<Session | null> {
  const { data, error } = await requireSupabase().auth.getSession();
  if (error) throw error;
  return data.session ?? null;
}

// ---------- Загрузка контекста семьи ----------

/**
 * Все операции семьи с пагинацией по 1000 строк (PostgREST не отдаёт больше за один запрос).
 * Порядок стабильный (дата/создание/ id), дубли по id отбрасываются. Если достигнут
 * TX_LOAD_CAP и в базе ещё есть строки — truncated=true (UI обязан предупредить пользователя).
 */
async function fetchAllTransactions(
  sb: ReturnType<typeof requireSupabase>,
  familyId: string,
): Promise<{ rows: Transaction[]; truncated: boolean }> {
  const rows: Transaction[] = [];
  const seen = new Set<string>();
  let from = 0;
  let truncated = false;

  const query = () =>
    sb
      .from('transactions')
      .select('*')
      .eq('family_id', familyId)
      .order('occurred_on', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: true });

  for (;;) {
    const { data, error } = await query().range(from, from + TX_PAGE_SIZE - 1);
    if (error) throw error;
    const page = (data ?? []) as Transaction[];
    for (const row of page) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        rows.push(row);
      }
    }
    if (page.length < TX_PAGE_SIZE) break;
    from += page.length;
    if (rows.length >= TX_LOAD_CAP) {
      // Проверяем, есть ли ещё строки за пределами лимита, чтобы не врать в предупреждении.
      const probe = await query().range(from, from);
      if (probe.error) throw probe.error;
      truncated = (probe.data ?? []).length > 0;
      break;
    }
  }
  return { rows, truncated };
}

/** Возвращает семью пользователя (первую) и все её данные или null, если семьи ещё нет. */
export async function fetchFamilyContext(userId: string): Promise<FamilyContext | null> {
  const sb = requireSupabase();
  const { data: membershipRows, error: memberError } = await sb
    .from('family_members')
    .select('family_id, user_id, display_name, role, created_at, families(*)')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .limit(1);
  if (memberError) throw memberError;
  const row = (membershipRows ?? [])[0] as
    | (FamilyMember & { families: Family | Family[] | null })
    | undefined;
  if (!row) return null;

  const famRaw = Array.isArray(row.families) ? row.families[0] : row.families;
  if (!famRaw) throw new Error('Не удалось загрузить данные семьи. Проверьте права доступа (RLS).');
  const family = famRaw;
  const me: FamilyMember = {
    family_id: row.family_id,
    user_id: row.user_id,
    display_name: row.display_name,
    role: row.role,
    created_at: row.created_at,
  };

  const txPromise = fetchAllTransactions(sb, family.id);
  const [membersRes, accountsRes, categoriesRes, txRes] = await Promise.all([
    sb.from('family_members').select('*').eq('family_id', family.id).order('created_at', { ascending: true }),
    sb.from('accounts').select('*').eq('family_id', family.id).order('created_at', { ascending: true }),
    sb.from('categories').select('*').eq('family_id', family.id).order('sort_order', { ascending: true }).order('name', { ascending: true }),
    txPromise,
  ]);
  const firstError = membersRes.error || accountsRes.error || categoriesRes.error;
  if (firstError) throw firstError;

  return {
    family,
    me,
    members: (membersRes.data ?? []) as FamilyMember[],
    accounts: (accountsRes.data ?? []) as Account[],
    categories: (categoriesRes.data ?? []) as Category[],
    transactions: txRes.rows,
    transactionsTruncated: txRes.truncated,
  };
}

// ---------- RPC ----------

function normalizeFamily(data: unknown): Family {
  const obj = Array.isArray(data) ? data[0] : data;
  if (obj && typeof obj === 'object' && 'id' in obj && 'invite_code' in obj) return obj as Family;
  throw new Error('Сервер не вернул данные семьи. Попробуйте ещё раз.');
}

export async function rpcCreateFamily(name: string, displayName: string): Promise<Family> {
  const { data, error } = await requireSupabase().rpc('create_family', {
    p_name: name.trim(),
    p_display_name: displayName.trim(),
  });
  if (error) throw error;
  return normalizeFamily(data);
}

export async function rpcJoinFamily(code: string, displayName: string): Promise<Family> {
  const { data, error } = await requireSupabase().rpc('join_family', {
    p_code: code.trim().toUpperCase(),
    p_display_name: displayName.trim(),
  });
  if (error) throw error;
  return normalizeFamily(data);
}

export async function rpcRegenerateInviteCode(): Promise<string> {
  const { data, error } = await requireSupabase().rpc('regenerate_invite_code');
  if (error) throw error;
  const value = Array.isArray(data) ? data[0] : data;
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object') {
    const first = Object.values(value as Record<string, unknown>)[0];
    if (typeof first === 'string' && first.trim()) return first.trim();
  }
  throw new Error('Сервер не вернул новый код приглашения');
}

// ---------- Счета ----------

export async function addAccount(familyId: string, name: string, kind: AccountKind): Promise<void> {
  const { error } = await requireSupabase().from('accounts').insert({ family_id: familyId, name: name.trim(), kind });
  if (error) throw error;
}

export async function renameAccount(id: string, name: string): Promise<void> {
  const { error } = await requireSupabase().from('accounts').update({ name: name.trim() }).eq('id', id);
  if (error) throw error;
}

export async function setAccountArchived(id: string, archived: boolean): Promise<void> {
  const { error } = await requireSupabase().from('accounts').update({ archived }).eq('id', id);
  if (error) throw error;
}

export async function deleteAccount(id: string): Promise<void> {
  const { error } = await requireSupabase().from('accounts').delete().eq('id', id);
  if (error) throw error;
}

// ---------- Категории ----------

export async function addCategory(
  familyId: string,
  name: string,
  kind: TxType,
  color: string,
  sortOrder: number,
): Promise<Category> {
  const { data, error } = await requireSupabase()
    .from('categories')
    .insert({ family_id: familyId, name: name.trim(), kind, color, sort_order: sortOrder })
    .select('*')
    .single();
  if (error) throw error;
  return data as Category;
}

export async function renameCategory(id: string, name: string): Promise<void> {
  const { error } = await requireSupabase().from('categories').update({ name: name.trim() }).eq('id', id);
  if (error) throw error;
}

export async function deleteCategory(id: string): Promise<void> {
  const { error } = await requireSupabase().from('categories').delete().eq('id', id);
  if (error) throw error;
}

// ---------- Операции ----------

export type NewTransactionInput = Pick<
  TransactionInsert,
  'family_id' | 'account_id' | 'category_id' | 'type' | 'amount_minor' | 'occurred_on' | 'description' | 'paid_by'
> & {
  created_by: string;
  currency?: Currency;
  base_currency?: 'BYN';
  base_amount_minor?: number;
  exchange_rate?: number;
  rate_date?: string;
  rate_source?: RateSource;
};

export async function createTransaction(input: NewTransactionInput): Promise<Transaction> {
  const { currency: rawCurrency, base_amount_minor, exchange_rate, rate_date, rate_source, ...rest } = input;
  const currency: Currency = rawCurrency ?? 'BYN';

  let base: Pick<TransactionInsert, 'base_currency' | 'base_amount_minor' | 'exchange_rate' | 'rate_date' | 'rate_source'>;
  if (currency === 'BYN') {
    base = {
      base_currency: 'BYN',
      base_amount_minor: rest.amount_minor,
      exchange_rate: 1,
      rate_date: rest.occurred_on,
      rate_source: 'base',
    };
  } else {
    if (!exchange_rate || exchange_rate <= 0 || base_amount_minor == null || base_amount_minor <= 0) {
      throw new Error('Не указан курс валюты для операции. Обновите курсы и попробуйте ещё раз.');
    }
    base = {
      base_currency: 'BYN',
      base_amount_minor,
      exchange_rate,
      rate_date: rate_date ?? rest.occurred_on,
      rate_source: rate_source ?? 'myfin.by',
    };
  }

  const insert: TransactionInsert = {
    ...rest,
    description: rest.description.trim(),
    currency,
    ...base,
    source: 'manual',
    external_id: null,
    raw_text: null,
    needs_review: false,
  };
  const { data, error } = await requireSupabase().from('transactions').insert(insert).select('*').single();
  if (error) throw error;
  return data as Transaction;
}

/** Обновление операции: source/external_id/family_id/created_by не меняются; needs_review сбрасывается. */
export async function updateTransaction(id: string, patch: TransactionUpdate): Promise<Transaction> {
  const update: TransactionUpdate = { ...patch, needs_review: false, updated_at: new Date().toISOString() };
  const { data, error } = await requireSupabase().from('transactions').update(update).eq('id', id).select('*').single();
  if (error) throw error;
  return data as Transaction;
}

export async function deleteTransaction(id: string): Promise<void> {
  const { error } = await requireSupabase().from('transactions').delete().eq('id', id);
  if (error) throw error;
}

/**
 * Импорт пачками: upsert с onConflict 'family_id,source,external_id' и ignoreDuplicates —
 * дубликаты молча пропускаются. Возвращает число вставленных, всего попытанных строк
 * и external_id реально вставленных строк (нужны, чтобы посчитать, сколько новых строк требует проверки).
 */
export async function importTransactions(
  rows: TransactionInsert[],
): Promise<{ inserted: number; total: number; insertedExternalIds: string[] }> {
  const sb = requireSupabase();
  let inserted = 0;
  const insertedExternalIds: string[] = [];
  for (let i = 0; i < rows.length; i += IMPORT_CHUNK) {
    const chunk = rows.slice(i, i + IMPORT_CHUNK);
    const { data, error } = await sb
      .from('transactions')
      .upsert(chunk, { onConflict: 'family_id,source,external_id', ignoreDuplicates: true })
      .select('id, external_id');
    if (error) throw error;
    const insertedRows = Array.isArray(data) ? (data as { id?: string; external_id?: string | null }[]) : [];
    inserted += insertedRows.length;
    for (const row of insertedRows) {
      if (row && typeof row.external_id === 'string') insertedExternalIds.push(row.external_id);
    }
  }
  return { inserted, total: rows.length, insertedExternalIds };
}
