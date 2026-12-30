# Starts MySQL, the server and the demo day. Needs apps/api/target/debug/vidya-api
set -euo pipefail
docker run -d --name db -e MYSQL_DATABASE=vidya -e MYSQL_USER=vidya -e MYSQL_PASSWORD=local -e MYSQL_RANDOM_ROOT_PASSWORD=1 -p 127.0.0.1:3312:3306 mysql:8.4 --character-set-server=utf8mb4 > /dev/null
export APP_ENV=development DATABASE_URL=mysql://vidya:local@127.0.0.1:3312/vidya DATA_KEY=$(openssl rand -base64 32) JWT_SECRET=$(openssl rand -hex 32) BIND=127.0.0.1:8900
chmod +x vidya-api
for i in $(seq 60); do docker exec db mysqladmin ping -h127.0.0.1 -uvidya -plocal >/dev/null 2>&1 && break; sleep 2; done
./vidya-api migrate; ./vidya-api seed
nohup ./vidya-api serve > server.log 2>&1 &
for i in $(seq 40); do curl -s -o /dev/null http://127.0.0.1:8900/ && break; sleep 1; done
python3 .try/demo.py
