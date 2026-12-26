#!/bin/sh
# Works as the user "app". It is root for a moment only: a volume from before this change belongs to root, and app could
# not make new folders in it. `docker exec` is still root: use `exec -u app` for a command that writes files. What root left
# all the same is handed over at the next start.
set -e
if [ "$(id -u)" = 0 ]; then
  for folder in $APP_VOLUMES; do
    if [ -d "$folder" ] && [ -n "$(find "$folder" ! -user app -print -quit)" ]; then
      echo "giving $folder to the user app (once; it takes a while when there are many files)"
      chown -R -h app:app "$folder" || true # a file may go meanwhile
    fi
  done
  export HOME=/home/app
  exec setpriv --reuid=app --regid=app --init-groups --no-new-privs "$@"
fi
exec "$@"
