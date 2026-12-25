const mongoose = require('mongoose');
const { createApp } = require('./app');
const { Profile } = require('./models');

const PORT = process.env.PORT || 8082;
const MONGO_URL = process.env.MONGO_URL;

if (!MONGO_URL) {
  console.error('MONGO_URL is required');
  process.exit(1);
}

mongoose
  .connect(MONGO_URL)
  // The unique index is what keeps one profile per user, so it has to exist before the first request.
  .then(() => Profile.init())
  .then(() => {
    const server = createApp().listen(PORT, () => {
      console.log(`Business Profile Service listening on port ${PORT}`);
    });
    process.once('SIGTERM', () => {
      setTimeout(() => process.exit(1), 8000).unref(); // Docker kills the container after 10s anyway
      server.close(() => mongoose.disconnect().then(() => process.exit(0)));
    });
  })
  .catch((err) => {
    console.error('could not start on MongoDB:', err.message);
    process.exit(1);
  });
