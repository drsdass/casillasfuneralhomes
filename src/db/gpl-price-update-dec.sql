-- Dec 2026 price changes: Hearse 270, Rental Casket (Brockton) 800. Post-Autopsy Care is already 175.
update gpl_items set price = case sku when 'TRN-102' then 270 when 'MER-104' then 800 else price end where sku in ('TRN-102','MER-104');
