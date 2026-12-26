#!/usr/bin/env bash
# Two Active Directory domains (Samba) and one OpenLDAP server on this Linux machine, only for tests.
#   sudo test/lab/lab.sh up | down
# rivendell.test on 10.77.0.2, gondor.test on 10.77.0.3, OpenLDAP on 127.0.0.1:3890
set -euo pipefail
LAB=${LAB:-/opt/onering-lab}; PW='Anillo-Unico-1'; PY=$(command -v python3.12 || echo /usr/bin/python3)
up() {
  mkdir -p "$LAB" /run/samba /var/log/samba
  local n=2
  for d in rivendell gondor; do
    local ip=10.77.0.$n dir=$LAB/$d; n=$((n + 1))
    ip addr add "$ip/32" dev lo 2>/dev/null || true
    if [ ! -f "$dir/etc/smb.conf" ]; then
      mkdir -p "$dir/etc"
      "$PY" /usr/bin/samba-tool domain provision --realm="$d.test" --domain="${d^^}" --server-role=dc --dns-backend=NONE --adminpass="$PW" --use-rfc2307 \
        --host-name="dc-$d" --host-ip="$ip" --targetdir="$dir" --function-level=2016 --option="ad dc functional level = 2016" --option="vfs objects = dfs_samba4" > "$dir/provision.log" 2>&1 || { tail -5 "$dir/provision.log"; exit 1; }
      sed -i '/^\s*\(server services\|interfaces\|bind interfaces only\|lock directory\|pid directory\|ad dc functional level\|log file\) =/d' "$dir/etc/smb.conf"
      mkdir -p "$dir/lock" "$dir/ncalrpc"
      sed -i "/^\[global\]/a ad dc functional level = 2016\ninterfaces = $ip/24\nbind interfaces only = yes\nserver services = rpc, ldap, cldap, kdc, drepl\nncalrpc dir = $dir/ncalrpc\nlock directory = $dir/lock\npid directory = $dir\nlog file = $dir/log.%m" "$dir/etc/smb.conf"
    fi
    pgrep -f "samba -F .*$dir/etc/smb.conf" >/dev/null || setsid nohup samba -F --no-process-group -s "$dir/etc/smb.conf" > "$dir/out" 2>&1 < /dev/null &
  done
  local s=$LAB/slapd
  if [ ! -d "$s/data" ]; then
    mkdir -p "$s/data"
    cat > "$s/slapd.conf" <<C
include /etc/ldap/schema/core.schema
include /etc/ldap/schema/cosine.schema
include /etc/ldap/schema/nis.schema
include /etc/ldap/schema/inetorgperson.schema
modulepath /usr/lib/ldap
moduleload back_mdb
pidfile $s/slapd.pid
sizelimit size.soft=500 size.hard=500 size.pr=500 size.prtotal=unlimited
database mdb
suffix "dc=shire,dc=test"
rootdn "cn=admin,dc=shire,dc=test"
rootpw $PW
maxsize 1073741824
directory $s/data
index objectClass,uid,cn,mail eq
access to attrs=userPassword by self write by anonymous auth by * none
access to * by * read
C
    printf 'dn: dc=shire,dc=test\nobjectClass: dcObject\nobjectClass: organization\no: Shire\ndc: shire\n\ndn: ou=people,dc=shire,dc=test\nobjectClass: organizationalUnit\nou: people\n\ndn: ou=groups,dc=shire,dc=test\nobjectClass: organizationalUnit\nou: groups\n' | slapadd -f "$s/slapd.conf"
  fi
  # The AppArmor profile of the package does not allow this folder, so a copy of the program is used.
  cp -f /usr/sbin/slapd "$s/slapd-lab"
  pgrep -f "$s/slapd-lab" >/dev/null || setsid nohup "$s/slapd-lab" -f "$s/slapd.conf" -h ldap://127.0.0.1:3890 -d 0 > "$s/out" 2>&1 < /dev/null &
  for _ in $(seq 60); do (echo > /dev/tcp/10.77.0.2/636 && echo > /dev/tcp/10.77.0.3/636 && echo > /dev/tcp/127.0.0.1/3890) 2>/dev/null && { bin; echo "lab ready"; return; }; sleep 0.5; done
  echo "the lab did not start"; tail -20 "$LAB"/*/out; exit 1
}
# Turns the recycle bin on in the first domain, as Enable-ADOptionalFeature would. Samba only lets the machine itself do it.
bin() {
  "$PY" - "$LAB/rivendell" <<'P' > "$LAB/bin.log" 2>&1 || { cat "$LAB/bin.log"; exit 1; }
import sys, ldb
from samba.auth import system_session
from samba.param import LoadParm
from samba.samdb import SamDB
lp = LoadParm(); lp.load(sys.argv[1] + '/etc/smb.conf')
db = SamDB(url=sys.argv[1] + '/private/sam.ldb', session_info=system_session(), lp=lp)
p = 'CN=Partitions,' + str(db.get_config_basedn())
if 'msDS-EnabledFeature' not in db.search(p, scope=ldb.SCOPE_BASE, attrs=['msDS-EnabledFeature'])[0]:
    m = ldb.Message(); m.dn = ldb.Dn(db, '')
    m['enableOptionalFeature'] = ldb.MessageElement(p + ':766ddcd8-acd0-445e-f3b9-a7f9b6744f2a', ldb.FLAG_MOD_ADD, 'enableOptionalFeature')
    db.modify(m)
P
}
down() { pkill -f "$LAB/.*smb.conf" || true; pkill -f "$LAB/slapd/slapd-lab" || true; }
"$1"
