---
title: Troubleshooting
description: Common issues and solutions for DeviceSDK
sidebar:
  order: 999
---


## CLI Issues

### Authentication Failed

**Symptom**: `devicesdk login` fails or shows "Unauthorized"

**Solutions**:
1. Clear existing credentials and log in again:
   ```bash
   devicesdk logout
   devicesdk login
   ```
   If mDNS isn't available on your network, pass `--host` explicitly:
   ```bash
   NODE_EXTRA_CA_CERTS=/path/to/ca.pem devicesdk login --host https://<server>:8080
   ```
   The built-in TLS CA is `DATA_DIR/tls/ca.pem`; use your reverse-proxy URL instead if you front the server.

2. Check that your server is reachable (e.g. open `https://<server>:8080` in a browser, or `curl --cacert /path/to/ca.pem https://<server>:8080/health`)

3. Verify you're using the latest CLI:
   ```bash
   npx @devicesdk/cli@latest --version
   ```

### TLS Certificate / Connection Errors

**Symptom**: `devicesdk whoami --json`, `devicesdk env list --json`, `devicesdk logs` or `devicesdk login` fails with `fetch failed` (older CLI) or `error.code` `tls_untrusted_ca`, `tls_hostname_mismatch`, `tls_cert_expired`, `tls_required`, `plaintext_server` or `tls_identity_unavailable`.

**Solutions**:
1. Production DeviceSDK servers serve HTTPS/WSS by default with a generated CA at `DATA_DIR/tls/ca.pem` (default `./data/tls/ca.pem`). Copy that file from the server over a channel you already trust (e.g. `scp`/SSH) and make Node trust it **before** starting the CLI:
   ```bash
   export NODE_EXTRA_CA_CERTS=/path/to/data/tls/ca.pem
   devicesdk login --host https://<server>:8080
   ```
   Prefixing a single command (`NODE_EXTRA_CA_CERTS=/path/to/ca.pem devicesdk whoami`) also works; setting it after Node starts does not.
2. Verify the copy by running `openssl x509 -in <DATA_DIR>/tls/ca.pem -noout -fingerprint -sha256` on the server and comparing it with the same command on the received file. `devicesdk tls status`/`GET /v1/admin/tls` only work from a machine that already trusts the CA; never rely on client-side `devicesdk tls fingerprint` to bootstrap or confirm trust (it reads the CA presented by the peer). Never disable TLS verification.
3. `tls_hostname_mismatch`: connect with a hostname/IP listed in the certificate SANs (or issue a certificate covering that name). `tls_cert_expired`: restart the server so it rotates the leaf, or fix the client clock.
4. `tls_required`: you used `http://` (or mDNS discovery returned `http://`) against a TLS server. Use `https://<server>:8080` and trust the CA as above. If any request went over `http://` on an untrusted network, revoke/rotate the token you used: it may have been sent in cleartext.
5. `plaintext_server`: you used `https://` against a server answering plain HTTP. Use `http://<server>:8080` only if this is your own server in explicit plaintext mode (`TLS_ENABLED=0` + `DEVICESDK_ALLOW_PLAINTEXT=1`), or enable TLS.
6. `tls_identity_unavailable`: `tls status` (without `--insecure`) or `tls fingerprint` was pointed at `http://` where no TLS server/identity could be inspected. Use an `https://` URL for a TLS-enabled server or HTTPS reverse proxy; a plain HTTP endpoint has no TLS identity at that URL.
7. If you front the server with a reverse proxy that has a publicly trusted certificate, use that `https://` URL instead; Node trusts it without `NODE_EXTRA_CA_CERTS`.

### Command Not Found

**Symptom**: `devicesdk: command not found`

**Solutions**:
1. Use npx directly:
   ```bash
   npx @devicesdk/cli [command]
   ```

2. Install globally:
   ```bash
   npm install -g @devicesdk/cli
   ```

3. Check Node.js version (requires 22+):
   ```bash
   node --version
   ```

### Build Failures

**Symptom**: `devicesdk build` fails with TypeScript errors

**Solutions**:
1. Check TypeScript errors:
   ```bash
   npx tsc --noEmit
   ```

2. Verify all imports are correct

3. Ensure `devicesdk.ts` config is valid

4. Clear build cache:
   ```bash
   rm -rf .devicesdk/
   devicesdk build
   ```

### Deploy Failures

**Symptom**: Deploy command fails or times out

**Solutions**:
1. Ensure you're authenticated:
   ```bash
   devicesdk whoami
   ```

2. Check build completes successfully:
   ```bash
   devicesdk build
   ```

3. Verify network connectivity

4. Check dashboard for deployment status

## Device Connection Issues

### Device Won't Connect

**Symptom**: Device offline in dashboard

**Solutions**:
1. **Check WiFi credentials**
   - Verify SSID and password
   - Ensure 2.4GHz network (5GHz not supported)

2. **Verify firmware**
   - Re-flash device: `devicesdk flash`
   - Check LED indicators

3. **Network requirements**
   - The device must be able to reach your server's host and port (e.g. `wss://<server>:8080`, pinned to the server CA; or port 443 through a TLS front)
   - No captive portal on WiFi
   - Check firewall rules

4. **Check device logs**
   - View in dashboard
   - Look for connection errors

### Frequent Disconnections

**Symptom**: Device connects then disconnects repeatedly

**Solutions**:
1. **Check WiFi signal strength**
   - Move device closer to router
   - Reduce interference

2. **Power supply**
   - Ensure stable power source
   - USB power must provide adequate current

3. **Code issues**
   - Check for crashes in device logs
   - Look for exceptions in `onDeviceConnect`

### Device Connects but Doesn't Respond

**Symptom**: Device shows online but doesn't handle messages

**Solutions**:
1. Check `onMessage` handler is implemented

2. Verify message types match:
   ```typescript
   // Your device script sends this type
   { type: 'gpio_write', ... }
   
   // Device must handle this type
   ```

3. Look for errors in device logs

4. Test with simulator first

## Hardware Issues

### GPIO Not Working

**Symptom**: Pin doesn't respond to commands

**Solutions**:
1. **Check pin number**
   - Verify correct GPIO number (not physical pin)
   - Example: GPIO 25, not Pin 25

2. **Pin configuration**
   - Ensure pin is configured as output/input
   - Check for conflicting configuration

3. **Hardware check**
   - Test with multimeter
   - Check for shorts
   - Verify connections

### ADC Readings Incorrect

**Symptom**: Analog readings are wrong or unstable

**Solutions**:
1. **Pin verification**
   - Use ADC-capable pins only (GP26, GP27, GP28)
   
2. **Voltage range**
   - Input must be 0-3.3V
   - Use voltage divider for higher voltages

3. **Grounding**
   - Ensure common ground
   - Check for ground loops

4. **Calibration**
   - Take multiple readings and average
   - Account for voltage reference variations

### I2C Not Working

**Symptom**: I2C sensor not responding

**Solutions**:
1. **Wiring check**
   - SDA and SCL connected correctly
   - Pull-up resistors present (4.7kΩ typical)
   - Common ground

2. **Address verification**
   - Use I2C scanner to find device address
   - Check sensor datasheet

3. **Power**
   - Sensor has adequate power
   - Correct voltage level (3.3V vs 5V)

## Flashing Issues

### Device Not Detected in BOOTSEL Mode

**Symptom**: `devicesdk flash` can't find device

**Solutions**:
1. **Enter BOOTSEL mode correctly**:
   - Disconnect USB
   - Hold BOOTSEL button
   - Connect USB while holding
   - Release button
   - Device appears as "RPI-RP2" drive

2. **USB cable**
   - Must support data (not power-only)
   - Try different cable

3. **USB port**
   - Try different USB port
   - Some hubs don't work well

### Flash Fails Partway Through

**Symptom**: Flashing starts but fails to complete

**Solutions**:
1. **Don't disconnect** during flash

2. **Clean flash**:
   - Download flash_nuke.uf2 from Raspberry Pi
   - Copy to BOOTSEL drive to erase completely
   - Re-flash DeviceSDK firmware

3. **Check disk space** on host computer

## Performance Issues

### High Latency

**Symptom**: Messages take long time to arrive

**Solutions**:
1. Check network latency (ping test)

2. Verify the device and server are on the same network and minimize hops between them

3. Reduce message size

4. Check for network congestion

### Message Loss

**Symptom**: Messages not received reliably

**Solutions**:
1. Implement acknowledgments for critical messages

2. Check message size (must be < 64KB)

3. Verify stable connection

4. Look for errors in logs

## Development Issues

### Simulator Not Starting

**Symptom**: `devicesdk dev` fails to start

**Solutions**:
1. **Port in use**:
   ```bash
   devicesdk dev --port 3001
   ```

2. **Check for errors** in terminal output

3. **Clear cache**:
   ```bash
   rm -rf .devicesdk/
   ```

### Hot Reload Not Working

**Symptom**: Changes don't apply automatically

**Solutions**:
1. Check for TypeScript errors in terminal

2. Restart dev server

3. Hard refresh browser (Cmd+Shift+R / Ctrl+Shift+R)

## Error Messages

### "Rate limit exceeded"

**Cause**: Too many failed authentication attempts in a short window - the server only rate-limits login/register (brute-force protection). There are no general per-request quotas.

**Solution**: Wait a moment and retry. This applies only to authentication endpoints.

### "Script execution timeout"

**Cause**: Code takes too long to execute

**Solutions**:
- Optimize code performance
- Keep handlers short; do heavy or batch computation outside the message handler
- Reduce message processing time

### "Invalid device credentials"

**Cause**: Device authentication failed

**Solution**: Re-flash device with `devicesdk flash`

## Getting Help

If you're still stuck:

1. **Check logs**
   - Device logs in dashboard
   - Script logs in dashboard
   - CLI output

2. **Join Discord**
   - [DeviceSDK Community](https://discord.gg/WuNhbXGsBy)
   - Share error messages and logs

3. **GitHub Issues**
   - Search existing issues
   - Create new issue with details

4. **Documentation**
   - [FAQ](/resources/faq/)
   - [CLI Reference](/cli/)
   - [Concepts](/concepts/architecture/)

## Debugging Tips

### Enable Verbose Logging

```bash
devicesdk deploy --verbose
```

### Check your server is up

You run the server yourself, so check it directly:
- `curl --cacert data/tls/ca.pem https://<server>:8080/health` - lightweight liveness probe, returns `{"success":true,"result":{"status":"ok"}}`
- `curl --cacert data/tls/ca.pem https://<server>:8080/ready` - readiness probe that verifies SQLite is writable, returns `{"success":true,"result":{"status":"ready",...}}` (or 503 if the database is unavailable)
- Inspect the server logs (e.g. `docker compose logs -f`)

### Isolate the Problem

1. Test with simulator first
2. Try minimal code example
3. Test individual components
4. Check one thing at a time

### Collect Information

When reporting issues, include:
- CLI version
- Error messages
- Code snippet
- Device logs
- Steps to reproduce
