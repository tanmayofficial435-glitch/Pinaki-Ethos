-- Pinaki Ethos project booking requests.
create table if not exists public.pe_project_bookings (
  id uuid primary key default gen_random_uuid(),
  booking_id text not null unique,
  customer_name text not null check (char_length(customer_name) between 2 and 80),
  email text not null check (char_length(email) between 5 and 160),
  phone text not null check (char_length(phone) between 7 and 24),
  service text not null check (char_length(service) between 1 and 80),
  preferred_date date not null,
  preferred_time text not null check (char_length(preferred_time) between 1 and 20),
  budget text not null default '',
  details text not null check (char_length(details) between 10 and 2500),
  status text not null default 'pending' check (status in ('pending','confirmed','declined','completed')),
  management_note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pe_project_bookings_created_idx on public.pe_project_bookings(created_at desc);
create index if not exists pe_project_bookings_status_idx on public.pe_project_bookings(status,created_at desc);
alter table public.pe_project_bookings enable row level security;
revoke all on public.pe_project_bookings from anon, authenticated;
grant all on public.pe_project_bookings to service_role;