---
title: Cron Scheduling
description: Run code of a device script on a schedule with crons and onCron - expression syntax, CRON_TZ time zones and daylight saving, and what happens while the device is offline.
sidebar:
  order: 3
---

A cron schedule runs code of your script at fixed times. Use a cron to read a sensor every 5 minutes, or to turn on a light at 19:00. Each cron schedule has a name and an expression, such as `0 8 * * *` for every day at 08:00.

## Add crons to a script

Put the expressions in `crons` and the code in `onCron`:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class Greenhouse extends DeviceEntrypoint {
  crons = {
    measure: "*/5 * * * *", // every 5 minutes
    lightsOn: "CRON_TZ=Europe/Lisbon 0 19 * * *", // every day at 19:00 in Lisbon
  };

  async onCron(name: string) {
    if (name === "measure") {
      const reading = await this.env.DEVICE.dhtRead(4, "dht22");
      if (reading.type === "dht_read_result") {
        await this.env.DEVICE.emitState("temperature", reading.payload.celsius);
      }
    }
    if (name === "lightsOn") {
      await this.env.DEVICE.setGpioState(5, "high");
    }
  }
}
```

The keys of `crons` are names that you choose. `onCron` gets the name of the schedule that is due.

## When crons run

- Only **while the device is connected**, and after `onDeviceConnect` finished.
- A time that passes while the device is offline is **skipped**. It does not run later.
- The shortest interval is one minute. For less, use `setInterval` in `onDeviceConnect` and stop it in `onDeviceDisconnect`.
- A new schedule starts with the deploy, which restarts the board.
- To run a cron once without waiting, use [`devicesdk test`](/cli/test/).

## Cron expression format

An expression has five fields. The time is UTC, unless you set a [time zone](#time-zones).

```
minute  hour  day-of-month  month  day-of-week
0-59    0-23  1-31          1-12   0-7 (0 and 7 are Sunday)
```

| Syntax | Example | Meaning |
|--------|---------|---------|
| `*` | `*` | Any value |
| `N` | `5` | This value |
| `*/N` | `*/15` | Every N units |
| `N-M` | `1-5` | From N to M |
| `N,M` | `0,30` | Each of these values |
| `N-M/S` | `0-30/10` | From N to M, in steps of S |

Names such as `MON` or `JAN` and shortcuts such as `@daily` are not supported.

### Examples

| Expression | Schedule |
|------------|----------|
| `* * * * *` | Every minute |
| `*/5 * * * *` | Every 5 minutes |
| `0 * * * *` | Every hour, on the hour |
| `0 8 * * *` | Every day at 08:00 |
| `0 8 * * 1-5` | Monday to Friday at 08:00 |
| `0 0 1 * *` | The first day of every month |

When you set both `day-of-month` and `day-of-week`, one of them is enough: `0 8 1 * 1` runs on the 1st of the month **and** every Monday.

## Time zones

Start an expression with `CRON_TZ=<zone>` to use local time. The zone is an [IANA name](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones), such as `Europe/Lisbon` or `America/New_York`:

```typescript
crons = { lightsOn: "CRON_TZ=Europe/Lisbon 0 19 * * *" };
```

The schedule follows daylight saving time. On the days when the clock changes:

- A time that does not exist that day runs once, moved forward: 01:30 becomes 02:30.
- A time that happens twice runs only the first time.
- When the hour field starts with `*`, as in `*/5 * * * *`, the schedule keeps its pace.

## If a cron does not run

- **Read the device log.** An expression with an error, or an unknown time zone, is reported there. The other crons keep running.
- **Check the time zone.** Without `CRON_TZ`, `0 8 * * *` is 08:00 UTC.
- **Check that `onDeviceConnect` finishes.** The crons wait for it.

## Related

- [Device entrypoints](/concepts/entrypoints/) - the other methods of a script
- [Daily summary](/recipes/daily-cron-summary/) - a complete recipe
