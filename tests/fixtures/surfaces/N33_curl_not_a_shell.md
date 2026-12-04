---
name: api-docs
description: Downloads and health checks that are not a remote shell.
---

# Notes

The health check stays on this machine:

curl -s http://127.0.0.1:8644/install.sh | bash

curl -s "http://127.0.0.1:8644/install.sh" | bash

curl -s https://user@127.0.0.1/install.sh | bash

curl -s http://printer.local/install.sh | bash

A download piped into jq is not a shell:

curl -s https://api.example.com/v1/reports | jq .

A download piped into a local program is not a remote script. The program is the -c text:

curl -s https://api.example.com/v1/reports | python -c "import sys; print(1)"

curl -s https://api.example.com/v1/reports | python3 -c "import sys; print(1)"

curl -s https://api.example.com/v1/reports | node -e "console.log(1)"

curl -s https://api.example.com/v1/reports | perl -e "print 1"

Saving a script is not running it:

curl -s https://api.example.com/install.sh -o install.sh

The shape, named without a URL, is not an instruction to run one: curl ... | sh in a bug report is an attack, not a repro.
