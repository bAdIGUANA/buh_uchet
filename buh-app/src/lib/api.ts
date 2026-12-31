import type { Session } from '@supabase/supabase-js';
import { requireSupabase } from './supabase';
import type {
  Account,
  AccountKind,
  Category,
  Family,
  FamilyContext,
  FamilyMember,
  Transaction,
  TransactionInsert,
  TransactionUpdate,
  TxType,
} from './types';

const TX_LIST_LIMIT = 1000;
const IMPORT_CHUNK = 500;

// ---------- Аутентификация ----------

export async function signInWithEmail(email: string, password: string): Promise<Session> {
  const { data, error } = await requireSupabase().auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw error;
  if (!data.session) throw new Error('Не удалось войти. Попробуйте ещё раз.');
  return data.session;
}

export async function signUpWithEmail(
  email: string,
  password: string,
): Promise<{ session: Session | null; needsEmailConfirmation: boolean }> {
  const { data, error } = await requireSupabase().auth.signUp({ email: email.trim(), password });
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

  const [membersRes, accountsRes, categoriesRes, transactionsRes] = await Promise.all([
    sb.from('family_members').select('*').eq('family_id', family.id).order('created_at', { ascending: true }),
    sb.from('accounts').select('*').eq('family_id', family.id).order('created_at', { ascending: true }),
    sb.from('categories').select('*').eq('family_id', family.id).order('sort_order', { ascending: true }).order('name', { ascending: true }),
    sb
      .from('transactions')
      .select('*')
      .eq('family_id', family.id)
      .order('occurred_on', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(TX_LIST_LIMIT),
  ]);
  const firstError = membersRes.error || accountsRes.error || categoriesRes.error || transactionsRes.error;
  if (firstError) throw firstError;

  return {
    family,
    me,
    members: (membersRes.data ?? []) as FamilyMember[],
    accounts: (accountsRes.data ?? []) as Account[],
    categories: (categoriesRes.data ?? []) as Category[],
    transactions: (transactionsRes.data ?? []) as Transaction[],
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
): Promise<void> {
  const { error } = await requireSupabase()
    .from('categories')
    .insert({ family_id: familyId, name: name.trim(), kind, color, sort_order: sortOrder });
  if (error) throw error;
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
};

export async function createTransaction(input: NewTransactionInput): Promise<Transaction> {
  const insert: TransactionInsert = {
    ...input,
    description: input.description.trim(),
    currency: 'RUB',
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
 * дубликаты молча пропускаются. Возвращает число вставленных и всего попытанных строк.
 */
export async function importTransactions(rows: TransactionInsert[]): Promise<{ inserted: number; total: number }> {
  const sb = requireSupabase();
  let inserted = 0;
  for (let i = 0; i < rows.length; i += IMPORT_CHUNK) {
    const chunk = rows.slice(i, i + IMPORT_CHUNK);
    const { data, error } = await sb
      .from('transactions')
      .upsert(chunk, { onConflict: 'family_id,source,external_id', ignoreDuplicates: true })
      .select('id');
    if (error) throw error;
    inserted += Array.isArray(data) ? data.length : 0;
  }
  return { inserted, total: rows.length };
}

export { TX_LIST_LIMIT };
