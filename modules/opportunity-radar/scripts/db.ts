import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const db = "opportunity_radar";
const port = 55492;
const admin = "radar_admin";

// Reject links before creating anything through them. Only our OS account may enter the socket directory.
function privateDir(path: string, create: boolean) {
  if (create && !existsSync(path)) mkdirSync(path, { mode: 0o700 });
  const st = lstatSync(path);
  if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o700)
    throw new Error(`需要当前用户独占的目录（0700，不能是链接）：${path}`);
}

function locations(dir: string) {
  // pg_ctl constructs a shell command internally, even though we launch it with execFile.
  if (resolve(dir) !== dir || !/^\/[\p{L}\p{N}._ /-]+$/u.test(dir))
    throw new Error("数据库目录须为不含特殊字符的绝对路径");
  const socket = join(dir, "pg_socket");
  if (Buffer.byteLength(join(socket, `.s.PGSQL.${port}`)) >= 104)
    throw new Error("数据库套接字路径过长，请缩短运行目录路径");
  let parent = dir;
  while (!existsSync(parent)) parent = dirname(parent);
  if (realpathSync.native(parent) !== parent) throw new Error("数据库路径不能经过符号链接");
  return { socket, data: join(dir, "pgdata") };
}

function config(socket: string) {
  return `# Opportunity Radar private cluster v1
cluster_name = '${db}'
listen_addresses = ''
unix_socket_directories = '${socket}'
unix_socket_permissions = 0700
port = ${port}
timezone = 'UTC'
shared_buffers = '32MB'
max_connections = 30
`;
}

function checkCluster(dir: string) {
  const { socket, data } = locations(dir);
  for (const path of [dir, data, socket]) privateDir(path, false);
  const read = (file: string) => {
    const path = join(data, file);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
      throw new Error(`专用数据库缺少有效的 ${file}，请检查目录或备份`);
    return readFileSync(path, "utf8");
  };
  if (
    read("PG_VERSION").trim() !== "17" ||
    read("postgresql.conf") !== config(socket) ||
    /^\s*[^#\s]/m.test(read("postgresql.auto.conf"))
  )
    throw new Error("不是本目录的 Opportunity Radar PostgreSQL 17 实例，拒绝操作");
  return { socket, data };
}

function command(dir: string, program: string, ...args: string[]) {
  return exec(program, args, {
    cwd: dir,
    env: { PATH: process.env.PATH, LC_ALL: "C", PGCONNECT_TIMEOUT: "5", PGPASSFILE: "/dev/null" },
  });
}

async function query(dir: string, ...commands: string[]) {
  const { stdout } = await command(
    dir,
    "psql",
    "-X",
    "-qAtw",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    admin,
    "-h",
    join(dir, "pg_socket"),
    "-p",
    String(port),
    "-d",
    "postgres",
    ...commands.flatMap((c) => ["-c", c]),
  );
  return stdout.trim();
}

async function running(dir: string) {
  const { data, socket } = checkCluster(dir);
  const pidFile = join(data, "postmaster.pid");
  if (!existsSync(pidFile)) return false;
  if (!lstatSync(pidFile).isFile()) throw new Error("数据库 PID 文件不安全");
  try {
    await command(dir, "pg_ctl", "status", "-D", data);
  } catch (e) {
    if ((e as { code?: number }).code === 3) return false;
    throw e;
  }
  const header = readFileSync(pidFile, "utf8").split("\n").slice(0, 5);
  const [pid, home, started, pidPort, sock] = header;
  const lock = join(socket, `.s.PGSQL.${port}.lock`);
  if (
    !/^[1-9]\d+$/.test(pid) ||
    home !== data ||
    !/^[1-9]\d{0,11}$/.test(started) ||
    !lstatSync(lock, { throwIfNoEntry: false })?.isFile() ||
    header.join("\n") !== readFileSync(lock, "utf8").split("\n").slice(0, 5).join("\n") ||
    pidPort !== String(port) ||
    sock !== socket ||
    !lstatSync(join(socket, `.s.PGSQL.${port}`)).isSocket()
  )
    throw new Error("数据库实例与运行目录不符");
  const identity = await query(
    dir,
    "SELECT current_setting('data_directory'), current_setting('listen_addresses'), current_setting('unix_socket_directories'), current_setting('port'), current_setting('cluster_name'), floor(extract(epoch from pg_postmaster_start_time()))::bigint",
  );
  // PG17 先写两个锁文件，再记录 SQL 启动时间；这几毫秒可能跨过整秒。
  const prefix = `${data}||${socket}|${port}|${db}|`;
  if (identity !== prefix + started && identity !== prefix + (Number(started) + 1))
    throw new Error("数据库进程与运行目录不符，拒绝操作");
  return true;
}

export function dbOptions(dataDir: string) {
  const { socket } = checkCluster(dataDir);
  if (!lstatSync(join(socket, `.s.PGSQL.${port}`), { throwIfNoEntry: false })?.isSocket())
    throw new Error("专用数据库套接字未就绪");
  return {
    host: socket,
    port,
    database: db,
    user: db,
    password: () => "",
    ssl: false,
    debug: false,
    max: 6,
    connect_timeout: 5,
    idle_timeout: 60,
    target_session_attrs: "read-write" as const,
    connection: { application_name: db },
  };
}

export async function startDb(dataDir: string): Promise<void> {
  const { data, socket } = locations(dataDir);
  const version = await exec("pg_ctl", ["--version"], { env: { PATH: process.env.PATH, LC_ALL: "C" } });
  if (!/PostgreSQL\) 17\./.test(version.stdout)) throw new Error("请安装 PostgreSQL 17 并将对应 bin 目录加入 PATH");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  privateDir(dataDir, false);
  const fresh = !existsSync(data);
  if (fresh) {
    privateDir(socket, true);
    mkdirSync(data, { mode: 0o700 });
    try {
      await command(
        dataDir,
        "initdb",
        "-D",
        data,
        "--no-locale",
        "-E",
        "UTF8",
        "--auth-local=trust",
        "--auth-host=scram-sha-256",
        "-U",
        admin,
        "--no-instructions",
      );
    } catch (e) {
      // initdb cleans up on failure but leaves the empty directory that we created.
      try {
        rmdirSync(data);
      } catch {
        /* Never remove residual data. */
      }
      throw e;
    }
    writeFileSync(join(data, "postgresql.conf"), config(socket));
  }
  const wasRunning = await running(dataDir);
  if (!wasRunning) {
    const log = join(dataDir, "postgres.log");
    const existing = lstatSync(log, { throwIfNoEntry: false });
    if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error("数据库日志不能是链接");
    await command(dataDir, "pg_ctl", "start", "-D", data, "-l", log, "-w", "-t", "30");
  }
  try {
    if (!wasRunning && !(await running(dataDir))) throw new Error("数据库未就绪");
    if (fresh)
      await query(
        dataDir,
        "CREATE ROLE opportunity_radar LOGIN",
        "CREATE DATABASE opportunity_radar OWNER opportunity_radar",
        "COMMENT ON DATABASE opportunity_radar IS '商机雷达专用库：保存私有信源、需求证据、机会和验证记录'",
      );
    if (
      (await query(
        dataDir,
        "SELECT rolname FROM pg_database d JOIN pg_roles r ON d.datdba=r.oid WHERE datname='opportunity_radar' AND rolcanlogin AND NOT rolsuper",
      )) !== db
    )
      throw new Error("商机雷达专用库缺失或所有者不符，请检查备份，未自动重建");
  } catch (e) {
    if (!wasRunning) await stopDb(dataDir);
    throw e;
  }
}

export async function stopDb(dataDir: string): Promise<void> {
  const { data } = locations(dataDir);
  if (!existsSync(data) || !(await running(dataDir))) return;
  await command(dataDir, "pg_ctl", "stop", "-D", data, "-m", "fast", "-w", "-t", "30");
}

export async function backupDb(dataDir: string): Promise<string> {
  if (!(await running(dataDir))) throw new Error("请先启动商机雷达专用数据库");
  const folder = join(dataDir, "backups");
  privateDir(folder, true);
  const target = join(folder, `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}.dump`);
  const tmp = target + ".partial";
  writeFileSync(tmp, "", { flag: "wx", mode: 0o600 });
  try {
    await command(
      dataDir,
      "pg_dump",
      "-w",
      "-Fc",
      "-U",
      db,
      "-h",
      join(dataDir, "pg_socket"),
      "-p",
      String(port),
      "-d",
      db,
      "-f",
      tmp,
    );
    renameSync(tmp, target);
    return target;
  } catch (e) {
    unlinkSync(tmp);
    throw e;
  }
}
