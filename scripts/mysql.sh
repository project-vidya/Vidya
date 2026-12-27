# Used by dev.sh and test.sh: a private MySQL on its own port, apart from every other project here.
# start_mysql DIR PORT DATABASE: sets DATABASE_URL and db_pid. Data stays in DIR.
start_mysql() {
  local dir=$1 port=$2 name=$3 init=()
  if ss -ltnH | grep -q ":$port "; then echo "Port $port is in use. Stop what is using it first."; exit 1; fi
  if [ ! -f "$dir/ready" ]; then
    # `ready` is written last, so a folder without it is only a failed first start
    rm -rf "$dir"; mkdir -p -m 700 "$dir"
    (umask 077; openssl rand -hex 24 > "$dir/password")
    mysqld --no-defaults --initialize-insecure --datadir="$dir/db" --log-error="$dir/log"
    printf '%s\n' "CREATE DATABASE $name CHARACTER SET utf8mb4;" \
      "CREATE USER vidya@'%' IDENTIFIED BY '$(cat "$dir/password")';" \
      "GRANT ALL ON $name.* TO vidya@'%';" \
      "ALTER USER root@localhost IDENTIFIED BY '$(cat "$dir/password")';" > "$dir/init.sql"
    chmod 600 "$dir/init.sql"
    init=(--init-file="$dir/init.sql")
  fi
  mysqld --no-defaults --datadir="$dir/db" --socket="$dir/s" --pid-file="$dir/pid" --bind-address=127.0.0.1 \
    --port="$port" --mysqlx=OFF --character-set-server=utf8mb4 --log-error="$dir/log" "${init[@]}" &
  db_pid=$!
  local ok=
  for _ in $(seq 120); do
    MYSQL_PWD=$(cat "$dir/password") mysql --no-defaults -uvidya -S "$dir/s" -e 'SELECT 1' "$name" >/dev/null 2>&1 && ok=1 && break
    kill -0 $db_pid 2>/dev/null || break
    sleep 0.5
  done
  [ -n "$ok" ] || { echo "MySQL did not start:"; tail -5 "$dir/log"; exit 1; }
  rm -f "$dir/init.sql"; touch "$dir/ready"
  export DATABASE_URL="mysql://vidya:$(cat "$dir/password")@127.0.0.1:$port/$name"
}
