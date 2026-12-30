-- A parent may type the mobile number in place of the number of the login, and no school says where to look
ALTER TABLE guardians ADD KEY ix_guardians_any_phone (phone);
