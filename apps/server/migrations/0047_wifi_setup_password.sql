-- Password of the network a device opens when it cannot join its Wi-Fi.
-- Derived one-way from the device token when the token is issued (only its
-- hash is stored); NULL for devices flashed before this existed.
ALTER TABLE devices ADD COLUMN wifi_setup_password TEXT;
