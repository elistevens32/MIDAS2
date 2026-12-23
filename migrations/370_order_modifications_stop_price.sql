-- Migration 370: stop price on order modifications (Hookup H2.8)
--
-- Order changes go through orders/replace-tracker. Besides limit price and
-- quantity, MIDAS changes stop prices (protective stops), so the requested
-- and confirmed stop price are recorded too. failed_reason records an IBKR
-- error that refused the modification (the order itself stays working).

-- UP
ALTER TABLE order_modifications ADD COLUMN requested_stop_cents INTEGER;
ALTER TABLE order_modifications ADD COLUMN confirmed_stop_cents INTEGER;
ALTER TABLE order_modifications ADD COLUMN failed_reason TEXT;

-- DOWN
ALTER TABLE order_modifications DROP COLUMN failed_reason;
ALTER TABLE order_modifications DROP COLUMN confirmed_stop_cents;
ALTER TABLE order_modifications DROP COLUMN requested_stop_cents;
