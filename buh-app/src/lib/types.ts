export type TxType = 'expense' | 'income';
export type AccountKind = 'cash' | 'card' | 'bank' | 'other';
export type TxSource = 'manual' | 'csv_import' | 'notification';
export type MemberRole = 'owner' | 'member';
export type Currency = 'BYN' | 'USD' | 'EUR' | 'RUB';
export type RateSource = 'base' | 'myfin.by' | 'manual';

export const CURRENCIES: Currency[] = ['BYN', 'USD', 'EUR', 'RUB'];
export const BASE_CURRENCY: 'BYN' = 'BYN';

export interface Family {
  id: string;
  name: string;
  currency: Currency;
  invite_code: string;
  created_by: string;
  created_at: string;
}

export interface FamilyMember {
  family_id: string;
  user_id: string;
  display_name: string;
  role: MemberRole;
  created_at: string;
}

export interface Account {
  id: string;
  family_id: string;
  name: string;
  kind: AccountKind;
  archived: boolean;
  created_at: string;
}

export interface Category {
  id: string;
  family_id: string;
  name: string;
  kind: TxType;
  color: string;
  sort_order: number;
}

export interface Transaction {
  id: string;
  family_id: string;
  account_id: string | null;
  category_id: string | null;
  type: TxType;
  amount_minor: number;
  currency: Currency;
  base_currency: 'BYN';
  base_amount_minor: number;
  exchange_rate: number;
  rate_date: string;
  rate_source: RateSource;
  occurred_on: string;
  description: string;
  paid_by: string | null;
  source: TxSource;
  external_id: string | null;
  raw_text: string | null;
  needs_review: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type TransactionInsert = Omit<Transaction, 'id' | 'created_at' | 'updated_at'>;
export type TransactionUpdate = Partial<
  Pick<
    Transaction,
    | 'account_id'
    | 'category_id'
    | 'type'
    | 'amount_minor'
    | 'currency'
    | 'base_currency'
    | 'base_amount_minor'
    | 'exchange_rate'
    | 'rate_date'
    | 'rate_source'
    | 'occurred_on'
    | 'description'
    | 'paid_by'
    | 'needs_review'
    | 'updated_at'
  >
>;

export interface FamilyContext {
  family: Family;
  me: FamilyMember;
  members: FamilyMember[];
  accounts: Account[];
  categories: Category[];
  /** Все операции семьи (от новых к старым); при превышении лимита загрузки — transactionsTruncated. */
  transactions: Transaction[];
  /** true, если сработал предохранитель пагинации и загружены не все операции. */
  transactionsTruncated?: boolean;
}

export const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = {
  cash: 'Наличные',
  card: 'Карта',
  bank: 'Банк',
  other: 'Другое',
};

export const ACCOUNT_KINDS: AccountKind[] = ['card', 'cash', 'bank', 'other'];

export const CATEGORY_PALETTE = [
  '#2563eb',
  '#0ea5e9',
  '#14b8a6',
  '#22c55e',
  '#84cc16',
  '#eab308',
  '#f97316',
  '#ef4444',
  '#ec4899',
  '#8b5cf6',
  '#64748b',
  '#0f766e',
];

export const DEFAULT_CATEGORY_COLOR = '#64748b';
