import dotenv from 'dotenv';
import path from 'path';
import connectDB from '../config/db.js';
import User from '../models/User.js';
import { seedingBlockedReason, getSeedPassword } from '../utils/seedAccounts.js';

// Load .env configuration
dotenv.config({ path: path.resolve('.env') });

const seedAdmin = async () => {
  try {
    const blocked = seedingBlockedReason();
    if (blocked) throw new Error(`Default accounts not seeded: ${blocked}.`);
    const password = getSeedPassword();

    await connectDB();
    console.log('PostgreSQL Connected successfully.');

    const email = 'admin@slt.lk';
    const exists = await User.findOne({ email });

    if (exists) {
      exists.password = password;
      exists._passwordModified = true;
      await exists.save();
      console.log(`\nAdmin account exists and password updated:`);
      console.log(`Email:    ${email}`);
    } else {
      await User.create({
        name: 'EasyApply Admin',
        email,
        password,
        role: 'Admin',
      });
      console.log(`\nAdmin account created successfully!`);
      console.log(`Email:    ${email}`);
    }
  } catch (error) {
    console.error('Error seeding admin user:', error.message);
  } finally {
    process.exit(0);
  }
};

seedAdmin();
