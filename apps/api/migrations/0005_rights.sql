-- Rights as switches. The list of permissions and their start values stand in `rights.rs`; these
-- tables hold only what a school has changed. Number 0004 is taken by a branch not merged yet.

-- A ready-made role has `role`, one a school makes itself has `name`. Without a row the start
-- values hold.
CREATE TABLE access_roles (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  role ENUM('PRINCIPAL','ACCOUNTANT','TEACHER'),
  name VARCHAR(60),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_access_roles_id (id),
  UNIQUE KEY uq_access_roles_role (school_id, role),
  UNIQUE KEY uq_access_roles_name (school_id, name),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  CHECK ((role IS NULL) <> (name IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE access_role_permissions (
  school_id BIGINT UNSIGNED NOT NULL,
  access_role_id BIGINT UNSIGNED NOT NULL,
  permission VARCHAR(40) CHARACTER SET ascii NOT NULL,
  reach ENUM('NONE','CLASS','TAUGHT','SCHOOL') NOT NULL,
  PRIMARY KEY (school_id, access_role_id, permission),
  FOREIGN KEY (school_id, access_role_id) REFERENCES access_roles (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One person has more or less than the roles say. While it holds, it replaces what they say.
CREATE TABLE user_permissions (
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  permission VARCHAR(40) CHARACTER SET ascii NOT NULL,
  reach ENUM('NONE','CLASS','TAUGHT','SCHOOL') NOT NULL,
  ends_on DATE,                                               -- the last day it holds, NULL = no end
  given_by BIGINT UNSIGNED NOT NULL,
  given_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, user_id, permission),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, given_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
