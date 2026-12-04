-- Rode este arquivo inteiro no SQL Editor do seu projeto Supabase (Database > SQL Editor).

-- ============ TABELAS ============

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  nome text not null,
  data_nascimento date not null,
  altura_cm numeric not null,
  meta_kcal_diaria integer not null default 2000,
  avatar_key text not null default 'avatar-1',
  created_at timestamptz not null default now()
);

create table if not exists public.weight_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  peso_kg numeric not null,
  data date not null default current_date,
  created_at timestamptz not null default now()
);

create table if not exists public.weight_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  peso_meta_kg numeric not null,
  data_alvo date not null,
  created_at timestamptz not null default now()
);

create table if not exists public.calorie_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kcal integer not null,
  descricao text,
  data date not null default current_date,
  hora time not null default current_time,
  created_at timestamptz not null default now()
);

create table if not exists public.exercise_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  minutos integer not null,
  kcal_gasta integer not null,
  descricao text,
  data date not null default current_date,
  created_at timestamptz not null default now()
);

create table if not exists public.main_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  titulo text not null,
  dias_totais integer not null,
  data_inicio date not null default current_date,
  created_at timestamptz not null default now()
);

create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  invite_code text not null unique,
  kcal_titulo text not null default 'Histórico de calorias',
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.groups add column if not exists kcal_titulo text not null default 'Histórico de calorias';

create table if not exists public.group_members (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create index if not exists weight_logs_user_data_idx on public.weight_logs (user_id, data);
create index if not exists calorie_logs_user_data_idx on public.calorie_logs (user_id, data);
create index if not exists exercise_logs_user_data_idx on public.exercise_logs (user_id, data);
create index if not exists main_goals_user_idx on public.main_goals (user_id);
create index if not exists group_members_user_idx on public.group_members (user_id);

-- ============ HELPER: usuários que compartilham grupo ============

create or replace function public.shares_group_with(target_user uuid)
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1
    from public.group_members gm1
    join public.group_members gm2 on gm1.group_id = gm2.group_id
    where gm1.user_id = auth.uid()
      and gm2.user_id = target_user
  );
$$;

-- ============ RLS ============

alter table public.profiles enable row level security;
alter table public.weight_logs enable row level security;
alter table public.weight_goals enable row level security;
alter table public.calorie_logs enable row level security;
alter table public.exercise_logs enable row level security;
alter table public.main_goals enable row level security;
alter table public.groups enable row level security;
alter table public.group_members enable row level security;

-- profiles: dono edita o próprio; dono e membros do mesmo grupo podem ver
create policy "profiles_select_self_or_group" on public.profiles
  for select using (id = auth.uid() or public.shares_group_with(id));

create policy "profiles_insert_self" on public.profiles
  for insert with check (id = auth.uid());

create policy "profiles_update_self" on public.profiles
  for update using (id = auth.uid());

-- weight_logs
create policy "weight_logs_select_self_or_group" on public.weight_logs
  for select using (user_id = auth.uid() or public.shares_group_with(user_id));

create policy "weight_logs_insert_self" on public.weight_logs
  for insert with check (user_id = auth.uid());

create policy "weight_logs_update_self" on public.weight_logs
  for update using (user_id = auth.uid());

create policy "weight_logs_delete_self" on public.weight_logs
  for delete using (user_id = auth.uid());

-- weight_goals
create policy "weight_goals_select_self_or_group" on public.weight_goals
  for select using (user_id = auth.uid() or public.shares_group_with(user_id));

create policy "weight_goals_insert_self" on public.weight_goals
  for insert with check (user_id = auth.uid());

create policy "weight_goals_update_self" on public.weight_goals
  for update using (user_id = auth.uid());

create policy "weight_goals_delete_self" on public.weight_goals
  for delete using (user_id = auth.uid());

-- calorie_logs
create policy "calorie_logs_select_self_or_group" on public.calorie_logs
  for select using (user_id = auth.uid() or public.shares_group_with(user_id));

create policy "calorie_logs_insert_self" on public.calorie_logs
  for insert with check (user_id = auth.uid());

create policy "calorie_logs_update_self" on public.calorie_logs
  for update using (user_id = auth.uid());

create policy "calorie_logs_delete_self" on public.calorie_logs
  for delete using (user_id = auth.uid());

-- exercise_logs
create policy "exercise_logs_select_self_or_group" on public.exercise_logs
  for select using (user_id = auth.uid() or public.shares_group_with(user_id));

create policy "exercise_logs_insert_self" on public.exercise_logs
  for insert with check (user_id = auth.uid());

create policy "exercise_logs_update_self" on public.exercise_logs
  for update using (user_id = auth.uid());

create policy "exercise_logs_delete_self" on public.exercise_logs
  for delete using (user_id = auth.uid());

-- main_goals
create policy "main_goals_select_self_or_group" on public.main_goals
  for select using (user_id = auth.uid() or public.shares_group_with(user_id));

create policy "main_goals_insert_self" on public.main_goals
  for insert with check (user_id = auth.uid());

create policy "main_goals_update_self" on public.main_goals
  for update using (user_id = auth.uid());

create policy "main_goals_delete_self" on public.main_goals
  for delete using (user_id = auth.uid());

-- groups: apenas membros podem ver o grupo (criação e entrada acontecem via RPCs abaixo)
create policy "groups_select_member" on public.groups
  for select using (
    exists (
      select 1 from public.group_members gm
      where gm.group_id = groups.id and gm.user_id = auth.uid()
    )
  );

-- qualquer membro do grupo pode editar (usado para o título do painel de kcal)
create policy "groups_update_member" on public.groups
  for update using (
    exists (
      select 1 from public.group_members gm
      where gm.group_id = groups.id and gm.user_id = auth.uid()
    )
  );

-- group_members: membros veem outros membros dos grupos que participam
create policy "group_members_select_same_group" on public.group_members
  for select using (public.shares_group_with(user_id) or user_id = auth.uid());

create policy "group_members_delete_self" on public.group_members
  for delete using (user_id = auth.uid());

-- ============ RPCs: criar e entrar em grupo ============
-- Criação/entrada em grupo é feita via função (security definer) porque a linha em
-- "groups" só fica visível para quem já é membro, e o próprio insert de "group_members"
-- precisa acontecer atomicamente junto com a criação/verificação do grupo.

create or replace function public.create_group(p_nome text)
returns public.groups
language plpgsql
security definer
as $$
declare
  v_code text;
  v_group public.groups;
begin
  v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  insert into public.groups (nome, invite_code, created_by)
  values (p_nome, v_code, auth.uid())
  returning * into v_group;

  insert into public.group_members (group_id, user_id)
  values (v_group.id, auth.uid());

  return v_group;
end;
$$;

create or replace function public.join_group_by_code(p_invite_code text)
returns public.groups
language plpgsql
security definer
as $$
declare
  v_group public.groups;
begin
  select * into v_group from public.groups where invite_code = upper(p_invite_code);

  if v_group.id is null then
    raise exception 'Código de convite inválido';
  end if;

  insert into public.group_members (group_id, user_id)
  values (v_group.id, auth.uid())
  on conflict do nothing;

  return v_group;
end;
$$;

-- ============ MIGRAÇÃO: desafio de grupo, medidas corporais, cor personalizada ============
-- Rode este bloco inteiro no SQL Editor do Supabase (idempotente, pode rodar de novo sem problema).

-- cor personalizada por pessoa (hex, ex: #ff6b6b); se nula, usa a cor automática por hash do id
alter table public.profiles add column if not exists cor text;

-- desafio agora é do grupo (não mais individual): tem data de início e fim explícitas
alter table public.main_goals add column if not exists group_id uuid references public.groups (id) on delete cascade;
alter table public.main_goals add column if not exists data_fim date;
alter table public.main_goals alter column dias_totais drop not null;

create index if not exists main_goals_group_idx on public.main_goals (group_id);

create or replace function public.is_group_member(target_group uuid)
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from public.group_members gm
    where gm.group_id = target_group and gm.user_id = auth.uid()
  );
$$;

drop policy if exists "main_goals_select_self_or_group" on public.main_goals;
drop policy if exists "main_goals_insert_self" on public.main_goals;
drop policy if exists "main_goals_update_self" on public.main_goals;
drop policy if exists "main_goals_delete_self" on public.main_goals;
drop policy if exists "main_goals_select_group_member" on public.main_goals;
drop policy if exists "main_goals_insert_group_member" on public.main_goals;

create policy "main_goals_select_group_member" on public.main_goals
  for select using (public.is_group_member(group_id));

create policy "main_goals_insert_group_member" on public.main_goals
  for insert with check (user_id = auth.uid() and public.is_group_member(group_id));

-- medidas corporais: nome livre + valor em cm, um registro por (pessoa, medida, data)
create table if not exists public.measurement_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  nome text not null,
  valor_cm numeric not null,
  data date not null default current_date,
  created_at timestamptz not null default now(),
  unique (user_id, nome, data)
);

create index if not exists measurement_logs_user_idx on public.measurement_logs (user_id, nome, data);

alter table public.measurement_logs enable row level security;

drop policy if exists "measurement_logs_select_self_or_group" on public.measurement_logs;
drop policy if exists "measurement_logs_insert_self" on public.measurement_logs;
drop policy if exists "measurement_logs_update_self" on public.measurement_logs;
drop policy if exists "measurement_logs_delete_self" on public.measurement_logs;

create policy "measurement_logs_select_self_or_group" on public.measurement_logs
  for select using (user_id = auth.uid() or public.shares_group_with(user_id));

create policy "measurement_logs_insert_self" on public.measurement_logs
  for insert with check (user_id = auth.uid());

create policy "measurement_logs_update_self" on public.measurement_logs
  for update using (user_id = auth.uid());

create policy "measurement_logs_delete_self" on public.measurement_logs
  for delete using (user_id = auth.uid());

-- ============ MIGRAÇÃO: tipo de refeição em calorie_logs ============
-- Usado para calcular a média de kcal consumidas por tipo de refeição
-- (café da manhã, almoço, lanche, janta, ceia, outro).

alter table public.calorie_logs add column if not exists tipo_refeicao text;

-- ============ MIGRAÇÃO: Finanças pessoais ============
-- Diferente das demais tabelas, finanças é 100% privado: o RLS de select
-- NÃO usa shares_group_with, nem o grupo pode ver os lançamentos de ninguém.

create table if not exists public.finance_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  tipo text not null check (tipo in ('receita', 'despesa')),
  valor numeric not null check (valor > 0),
  categoria text not null,
  descricao text,
  data date not null default current_date,
  created_at timestamptz not null default now()
);

create index if not exists finance_logs_user_data_idx on public.finance_logs (user_id, data);

create table if not exists public.finance_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  valor_meta numeric not null,
  mes_ano date not null,
  created_at timestamptz not null default now(),
  unique (user_id, mes_ano)
);

create table if not exists public.finance_balances (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  valor numeric not null default 0,
  data date not null default current_date,
  created_at timestamptz not null default now(),
  unique (user_id)
);

alter table public.finance_logs enable row level security;
alter table public.finance_goals enable row level security;
alter table public.finance_balances enable row level security;

create policy "finance_logs_select_self" on public.finance_logs
  for select using (user_id = auth.uid());

create policy "finance_logs_insert_self" on public.finance_logs
  for insert with check (user_id = auth.uid());

create policy "finance_logs_update_self" on public.finance_logs
  for update using (user_id = auth.uid());

create policy "finance_logs_delete_self" on public.finance_logs
  for delete using (user_id = auth.uid());

create policy "finance_goals_select_self" on public.finance_goals
  for select using (user_id = auth.uid());

create policy "finance_goals_insert_self" on public.finance_goals
  for insert with check (user_id = auth.uid());

create policy "finance_goals_update_self" on public.finance_goals
  for update using (user_id = auth.uid());

create policy "finance_goals_delete_self" on public.finance_goals
  for delete using (user_id = auth.uid());

create policy "finance_balances_select_self" on public.finance_balances
  for select using (user_id = auth.uid());

create policy "finance_balances_insert_self" on public.finance_balances
  for insert with check (user_id = auth.uid());

create policy "finance_balances_update_self" on public.finance_balances
  for update using (user_id = auth.uid());

create policy "finance_balances_delete_self" on public.finance_balances
  for delete using (user_id = auth.uid());

-- ============ MIGRAÇÃO: Desmame do cartão de crédito ============
-- Meio de pagamento (débito/pix/dinheiro vs. crédito) e classe do gasto
-- (fixa vs. diário) em cada lançamento, mais renda mensal + meta de teto
-- diário reduzido, para calcular o limite diário e projetar a fatura.

alter table public.finance_logs add column if not exists forma_pagamento text check (forma_pagamento in ('debito', 'credito'));
alter table public.finance_logs add column if not exists classe text check (classe in ('fixa', 'diario'));

create table if not exists public.finance_income (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  mes_ano date not null,
  salario numeric,
  meta_diaria numeric,
  created_at timestamptz not null default now(),
  unique (user_id, mes_ano)
);

alter table public.finance_income enable row level security;

create policy "finance_income_select_self" on public.finance_income
  for select using (user_id = auth.uid());

create policy "finance_income_insert_self" on public.finance_income
  for insert with check (user_id = auth.uid());

create policy "finance_income_update_self" on public.finance_income
  for update using (user_id = auth.uid());

create policy "finance_income_delete_self" on public.finance_income
  for delete using (user_id = auth.uid());

-- ============ MIGRAÇÃO: Assinaturas e pagamentos agendados ============
-- Assinatura = lançamento recorrente (ex: Netflix todo dia 10). Ao abrir a
-- aba Finanças, o app garante que o lançamento do mês corrente já existe em
-- finance_logs (subscription_id aponta pra origem). Pagamento agendado é só
-- um finance_logs normal com data futura — a tela de Finanças identifica isso
-- comparando com a data de hoje.

create table if not exists public.finance_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  tipo text not null check (tipo in ('receita', 'despesa')),
  valor numeric not null check (valor > 0),
  categoria text not null,
  forma_pagamento text check (forma_pagamento in ('debito', 'credito')),
  classe text check (classe in ('fixa', 'diario')),
  descricao text,
  dia_mes integer not null check (dia_mes between 1 and 31),
  ativa boolean not null default true,
  data_inicio date not null default current_date,
  created_at timestamptz not null default now()
);

create index if not exists finance_subscriptions_user_idx on public.finance_subscriptions (user_id);

alter table public.finance_logs add column if not exists subscription_id uuid references public.finance_subscriptions (id) on delete set null;

alter table public.finance_subscriptions enable row level security;

create policy "finance_subscriptions_select_self" on public.finance_subscriptions
  for select using (user_id = auth.uid());

create policy "finance_subscriptions_insert_self" on public.finance_subscriptions
  for insert with check (user_id = auth.uid());

create policy "finance_subscriptions_update_self" on public.finance_subscriptions
  for update using (user_id = auth.uid());

create policy "finance_subscriptions_delete_self" on public.finance_subscriptions
  for delete using (user_id = auth.uid());

-- ============ MIGRAÇÃO: Metas por categoria ============
-- Reserva um valor por categoria de despesa no mês (ex: Mercado), acompanhado
-- separado da meta geral do mês.

create table if not exists public.finance_category_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  mes_ano date not null,
  categoria text not null,
  valor_meta numeric not null,
  created_at timestamptz not null default now(),
  unique (user_id, mes_ano, categoria)
);

alter table public.finance_category_goals enable row level security;

create policy "finance_category_goals_select_self" on public.finance_category_goals
  for select using (user_id = auth.uid());

create policy "finance_category_goals_insert_self" on public.finance_category_goals
  for insert with check (user_id = auth.uid());

create policy "finance_category_goals_update_self" on public.finance_category_goals
  for update using (user_id = auth.uid());

create policy "finance_category_goals_delete_self" on public.finance_category_goals
  for delete using (user_id = auth.uid());

-- ============ MIGRAÇÃO: evita duplicar lançamento de assinatura ============
-- Sem isso, duas chamadas concorrentes de materializeSubscriptions (ex: React
-- StrictMode remontando o componente) podiam ambas ver "ainda não existe" e
-- inserir o mesmo lançamento duas vezes. Com o índice único, a segunda vira
-- no-op (ON CONFLICT DO NOTHING) em vez de duplicar.

create unique index if not exists finance_logs_subscription_data_unique
  on public.finance_logs (subscription_id, data)
  where subscription_id is not null;

-- ============ MIGRAÇÃO: Finanças simplificada ============
-- Reduz Finanças a 3 conceitos: entrada, saída (na conta ou no cartão) e
-- fatura do cartão. Nada é apagado: categoria/classe/assinaturas/metas ficam
-- de fora da tela nova, mas os dados antigos continuam no banco.
--
-- fatura_paga marca se uma saída no cartão (forma_pagamento = 'credito') já
-- foi coberta por um pagamento de fatura. Só assim o saldo em conta nunca
-- desconta a mesma compra duas vezes (uma na hora da compra, outra quando a
-- fatura fecha) — que era a origem do cálculo sem sentido na tela antiga.

alter table public.finance_logs alter column categoria drop not null;
alter table public.finance_logs add column if not exists fatura_paga boolean not null default false;

-- ============ MIGRAÇÃO: reverter pagamento da fatura ============
-- eh_pagamento_fatura marca o lançamento de débito criado por "Pagar fatura
-- agora". pagamento_id, nas saídas do cartão, aponta pra esse lançamento —
-- é o que permite desfazer com segurança: apaga o pagamento e reabre exatamente
-- as compras que ele tinha fechado, sem adivinhar por data/descrição.

alter table public.finance_logs add column if not exists eh_pagamento_fatura boolean not null default false;
alter table public.finance_logs add column if not exists pagamento_id uuid references public.finance_logs (id) on delete set null;

-- ============ MIGRAÇÃO: sexo (pra taxa metabólica basal) ============
-- Usado na fórmula de Mifflin-St Jeor pra estimar quanto a pessoa deixou de
-- consumir no dia com base no gasto real (TMB + exercício), não só na meta
-- fixa de kcal. Peso vem do lançamento mais recente em weight_logs, altura e
-- idade já existiam em profiles (altura_cm, data_nascimento).

alter table public.profiles add column if not exists sexo text check (sexo in ('M', 'F'));

-- ============ MIGRAÇÃO: permite editar/excluir desafio do grupo ============
-- A migração anterior (desafio de grupo) derrubou "main_goals_update_self" e
-- "main_goals_delete_self" e so recriou select/insert. Sem policy de update,
-- o Postgres RLS aceita o UPDATE mas silenciosamente afeta 0 linhas (sem
-- erro) — por isso "editar desafio atual" nao fazia nada. Qualquer membro do
-- grupo pode editar/excluir, mesmo padrao ja usado em "groups_update_member".

create policy "main_goals_update_group_member" on public.main_goals
  for update using (public.is_group_member(group_id));

create policy "main_goals_delete_group_member" on public.main_goals
  for delete using (public.is_group_member(group_id));

-- ============ MIGRAÇÃO: registro de água ============
-- Meta diária em ml em profiles (mesmo padrão de meta_kcal_diaria). Visível
-- pro grupo, igual peso/calorias/exercício (não é dado financeiro).

alter table public.profiles add column if not exists meta_agua_ml integer not null default 2000;

create table if not exists public.water_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  ml integer not null check (ml > 0),
  data date not null default current_date,
  created_at timestamptz not null default now()
);

create index if not exists water_logs_user_data_idx on public.water_logs (user_id, data);

alter table public.water_logs enable row level security;

create policy "water_logs_select_self_or_group" on public.water_logs
  for select using (user_id = auth.uid() or public.shares_group_with(user_id));

create policy "water_logs_insert_self" on public.water_logs
  for insert with check (user_id = auth.uid());

create policy "water_logs_update_self" on public.water_logs
  for update using (user_id = auth.uid());

create policy "water_logs_delete_self" on public.water_logs
  for delete using (user_id = auth.uid());

-- ============ MIGRAÇÃO: planejamento (pastas/itens) ============
-- Árvore genérica pra montar planejamento de rotina/exercícios/água/cardápio
-- por pessoa: cada nó é uma "pasta" (categoria/subcategoria) ou um "item"
-- (linha dentro dela), com parent_id apontando pro pai (null = pasta de
-- topo). texto é o nome/descrição, valor é um campo livre opcional (horário,
-- séries, quantidade...). ordem controla a posição entre os irmãos.
-- Diferente do resto do app: aqui QUALQUER membro do grupo pode ver E editar
-- o planejamento de qualquer outro membro (é um quadro colaborativo, tipo
-- alguém montando o plano de outra pessoa), não só o dono.

create table if not exists public.plan_nodes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  parent_id uuid references public.plan_nodes (id) on delete cascade,
  tipo text not null check (tipo in ('pasta', 'item')),
  texto text not null,
  valor text,
  ordem integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists plan_nodes_user_parent_idx on public.plan_nodes (user_id, parent_id, ordem);

alter table public.plan_nodes enable row level security;

create policy "plan_nodes_select_group" on public.plan_nodes
  for select using (user_id = auth.uid() or public.shares_group_with(user_id));

create policy "plan_nodes_insert_group" on public.plan_nodes
  for insert with check (user_id = auth.uid() or public.shares_group_with(user_id));

create policy "plan_nodes_update_group" on public.plan_nodes
  for update using (user_id = auth.uid() or public.shares_group_with(user_id));

create policy "plan_nodes_delete_group" on public.plan_nodes
  for delete using (user_id = auth.uid() or public.shares_group_with(user_id));

-- ============ MIGRAÇÃO: proteína, categoria de exercício ============
-- Água saiu de uso (a tabela water_logs continua existindo, só não é mais
-- referenciada no app). Proteína entra em calorie_logs. Exercício ganha
-- categoria obrigatória (cardio/força) e subcategoria livre — sem tabela de
-- referência: o autocomplete usa os valores já digitados pelo próprio usuário,
-- igual já funciona pro nome das medidas corporais.

alter table public.calorie_logs add column if not exists proteina_g numeric;

alter table public.exercise_logs add column if not exists categoria text check (categoria in ('cardio', 'forca'));
alter table public.exercise_logs add column if not exists subcategoria text;

-- ============ MIGRAÇÃO: caixinhas ============
-- Caixinha = reserva dentro da própria conta, igual às do Nubank: só entra
-- dinheiro vindo do saldo em conta (transferência), só sai voltando pro
-- saldo em conta. Cada depósito/retirada é registrado como um finance_logs
-- normal (despesa/receita) marcado com eh_transferencia_caixinha, pra contar
-- certinho no saldo em conta sem precisar duplicar a lógica de cálculo.
-- rendimento_caixinha guarda o valor que o usuário mesmo informa na retirada
-- (a caixinha rende uns centavos que o app não tem como saber sozinho).
--
-- caixinha_id em finance_logs tem um segundo uso: uma despesa futura comum
-- (não uma transferência) pode ser "vinculada" a uma caixinha só pra avisar
-- a projeção que aquele valor já está reservado e não deveria ser descontado
-- de novo. Isso é só informativo — no dia do vencimento nada acontece sozinho,
-- quem decide se usa o dinheiro da caixinha é o usuário, retirando na hora.

create table if not exists public.finance_pockets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  nome text not null,
  saldo numeric not null default 0,
  created_at timestamptz not null default now()
);

alter table public.finance_pockets enable row level security;

create policy "finance_pockets_select_self" on public.finance_pockets
  for select using (user_id = auth.uid());

create policy "finance_pockets_insert_self" on public.finance_pockets
  for insert with check (user_id = auth.uid());

create policy "finance_pockets_update_self" on public.finance_pockets
  for update using (user_id = auth.uid());

create policy "finance_pockets_delete_self" on public.finance_pockets
  for delete using (user_id = auth.uid());

alter table public.finance_logs add column if not exists caixinha_id uuid references public.finance_pockets (id) on delete set null;
alter table public.finance_logs add column if not exists eh_transferencia_caixinha boolean not null default false;
alter table public.finance_logs add column if not exists rendimento_caixinha numeric;

-- ============ MIGRAÇÃO: dono do grupo pode remover membros ============
-- Só quem criou o grupo (groups.created_by) pode remover outra pessoa dele.
-- Continua não existindo "sair do grupo" na tela por pedido explícito — isso
-- aqui é só o criador tirando outra pessoa, não a própria pessoa saindo.

create policy "group_members_delete_by_owner" on public.group_members
  for delete using (
    exists (
      select 1 from public.groups
      where groups.id = group_members.group_id
        and groups.created_by = auth.uid()
    )
  );

-- ============ MIGRAÇÃO: confirmar lançamento agendado ============
-- Lançamento futuro (entrada ou saída na conta) agora nasce com
-- confirmado = false. Quando a data chega, ele NÃO entra mais sozinho no
-- saldo — fica destacado em Lançamentos esperando a pessoa clicar em
-- "Confirmar pagamento/recebimento" (dá pra conferir no banco antes de
-- contar como certo). Lançamento com data de hoje/passado, ou no cartão de
-- crédito (que já depende de "Pagar fatura agora" pra mexer no saldo),
-- nasce confirmado — não precisa de outro clique. Default true pra não
-- deixar nada que já existe pendente de uma hora pra outra.

alter table public.finance_logs add column if not exists confirmado boolean not null default true;

-- ============ MIGRAÇÃO: tarefas (quadro Kanban) ============
-- Gerenciador de tarefas pessoal. Igual a finanças, é 100% privado: o RLS
-- NÃO usa shares_group_with, então ninguém do grupo vê as tarefas de outro.
-- status = coluna do quadro. ordem é double precision pra poder soltar um
-- cartão entre dois outros (fica com a média das ordens vizinhas) sem
-- renumerar a coluna inteira. concluida_em é preenchido quando vai pra
-- "feito" e limpo quando sai de lá.

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  titulo text not null check (length(trim(titulo)) > 0),
  area text,
  prazo date,
  observacao text,
  status text not null default 'a_fazer' check (status in ('a_fazer', 'fazendo', 'aguardando', 'feito')),
  ordem double precision not null default 0,
  concluida_em timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists tasks_user_status_idx on public.tasks (user_id, status, ordem);

alter table public.tasks enable row level security;

drop policy if exists "tasks_select_self" on public.tasks;
create policy "tasks_select_self" on public.tasks
  for select using (user_id = auth.uid());

drop policy if exists "tasks_insert_self" on public.tasks;
create policy "tasks_insert_self" on public.tasks
  for insert with check (user_id = auth.uid());

drop policy if exists "tasks_update_self" on public.tasks;
create policy "tasks_update_self" on public.tasks
  for update using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "tasks_delete_self" on public.tasks;
create policy "tasks_delete_self" on public.tasks
  for delete using (user_id = auth.uid());
