-- Adds Threads as a posting channel.
alter table social_accounts drop constraint if exists social_accounts_platform_check;
alter table social_accounts add constraint social_accounts_platform_check check (platform in ('facebook','instagram','youtube','tiktok','threads'));
alter table social_targets drop constraint if exists social_targets_platform_check;
alter table social_targets add constraint social_targets_platform_check check (platform in ('facebook','instagram','youtube','tiktok','threads'));
