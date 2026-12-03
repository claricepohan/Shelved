#!/usr/bin/env bash
# Download the publisher pages used by test/harness.html into test/fixtures/.
# They are not committed (publisher HTML is copyrighted). Some sites (PubMed, Wiley,
# ScienceDirect, bioRxiv) block scripted downloads, so only these three are fetched.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p fixtures
UA="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
fetch() {
  curl -sSL --compressed -A "$UA" -H "Accept: text/html" -o "fixtures/$1" \
    -w "fixtures/$1  HTTP %{http_code}  %{size_download} bytes\n" "$2"
}
fetch nature.html "https://www.nature.com/articles/s41586-019-1711-4"
fetch pmc.html    "https://pmc.ncbi.nlm.nih.gov/articles/PMC6907074/"
fetch plos.html   "https://journals.plos.org/plosbiology/article?id=10.1371/journal.pbio.3000411"
