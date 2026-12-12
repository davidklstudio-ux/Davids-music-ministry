alter table public.software_access_requests
  drop constraint software_access_requests_platform_check,
  add constraint software_access_requests_platform_check
    check (platform in ('windows', 'android', 'web'));
