---
title: "Error: script_error"
description: The method of the device script failed or returned a value that is not JSON.
sidebar:
  label: script_error
  order: 999
---

## What it means

Someone called a method of the device script, with the API, `devicesdk call` or
the MCP tool `devicesdk_call_method`, and the method threw an error. The message
is the one from the script. The API reports a returned value that cannot be sent
as JSON, such as a function, with the code `result_not_serializable`.

## How to fix it

- Read the message, and the **Logs** page of the device for the line of the error.
- A method that sends a command fails when the device is offline. Catch the error
  in the script if that is expected.
- Return plain values: strings, numbers, booleans, arrays and objects.
