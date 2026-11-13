-- Rollback for 0001_jelly_timeline.sql: function, policies, tables in reverse order.
begin;

drop function if exists public.commit_schedule(text, integer, jsonb);

drop policy if exists schedule_revisions_select_own on public.schedule_revisions;
drop policy if exists schedule_revisions_insert_own on public.schedule_revisions;

drop policy if exists task_allocations_select_own on public.task_allocations;
drop policy if exists task_allocations_insert_own on public.task_allocations;
drop policy if exists task_allocations_update_own on public.task_allocations;
drop policy if exists task_allocations_delete_own on public.task_allocations;

drop policy if exists tasks_select_own on public.tasks;
drop policy if exists tasks_insert_own on public.tasks;
drop policy if exists tasks_update_own on public.tasks;
drop policy if exists tasks_delete_own on public.tasks;

drop policy if exists anchors_select_own on public.anchors;
drop policy if exists anchors_insert_own on public.anchors;
drop policy if exists anchors_update_own on public.anchors;
drop policy if exists anchors_delete_own on public.anchors;

drop policy if exists schedules_select_own on public.schedules;
drop policy if exists schedules_insert_own on public.schedules;
drop policy if exists schedules_update_own on public.schedules;
drop policy if exists schedules_delete_own on public.schedules;

drop policy if exists profiles_select_own on public.profiles;
drop policy if exists profiles_insert_own on public.profiles;
drop policy if exists profiles_update_own on public.profiles;
drop policy if exists profiles_delete_own on public.profiles;

drop table if exists public.schedule_revisions;
drop table if exists public.task_allocations;
drop table if exists public.tasks;
drop table if exists public.anchors;
drop table if exists public.schedules;
drop table if exists public.profiles;

commit;
