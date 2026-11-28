-- TV Board: a check mark beside the casket (in stock / order placed). Set per case on the case page.
alter table cases add column if not exists board_casket text;
notify pgrst, 'reload schema';
