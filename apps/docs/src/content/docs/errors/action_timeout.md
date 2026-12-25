---
title: "Error: action_timeout"
description: The method of the device script did not finish within 30 seconds.
sidebar:
  label: action_timeout
  order: 999
---

## What it means

Someone called a method of the device script and it gave no result in 30
seconds. The method is not cancelled: it may still be running.

## How to fix it

- Check the logs of the device before you call it again, because its effect may
  happen twice.
- Return at once and do the long work afterwards, for example in `onCron`.
