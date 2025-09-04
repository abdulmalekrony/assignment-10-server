
const express = require('express');
const cors = require('cors');
require('dotenv').config();
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');

const app = express();
const port = process.env.PORT || 3000;

// Middlewares
app.use(cors());
app.use(express.json());

// Build Mongo URI from .env (make sure db_user & db_pass are set)
const uri = `mongodb+srv://${process.env.db_user}:${process.env.db_pass}@cluster0.l19ludi.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    await client.connect();

    const db = client.db('groupDB');
    const groupsCollection = db.collection('groups');
    const usersCollection = db.collection('users');

    // Create indexes for faster queries (idempotent)
    await groupsCollection.createIndex({ ownerEmail: 1 });
    await groupsCollection.createIndex({ members: 1 });

    // --------------------------
    // GROUPS ROUTES
    // --------------------------

    // GET /groups
    // - no query -> all groups
    // - ?ownerEmail=email -> groups created by ownerEmail
    // - ?participant=email -> groups where ownerEmail == email OR members includes email
    app.get('/groups', async (req, res) => {
      try {
        const { ownerEmail, participant } = req.query;
        let query = {};

        if (participant) {
          query = { $or: [{ ownerEmail: participant }, { members: participant }] };
        } else if (ownerEmail) {
          query = { ownerEmail };
        }

        const result = await groupsCollection.find(query).toArray();
        res.send(result);
      } catch (err) {
        console.error('GET /groups error:', err);
        res.status(500).send({ error: 'Failed to fetch groups' });
      }
    });

    // GET /groups/:id  -> single group (for Details page)
    app.get('/groups/:id', async (req, res) => {
      try {
        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
          return res.status(400).send({ error: 'Invalid group id' });
        }
        const group = await groupsCollection.findOne({ _id: new ObjectId(id) });
        if (!group) return res.status(404).send({ error: 'Group not found' });
        res.send(group);
      } catch (err) {
        console.error('GET /groups/:id error:', err);
        res.status(500).send({ error: 'Failed to fetch group' });
      }
    });

    // POST /groups  -> create group, attach sensible defaults
    app.post('/groups', async (req, res) => {
      try {
        const newGroup = req.body || {};

        if (!newGroup.name || typeof newGroup.name !== 'string' || newGroup.name.trim() === '') {
          return res.status(400).send({ error: 'Group name is required' });
        }

        // set createdAt
        const now = new Date();
        newGroup.createdAt = newGroup.createdAt ? new Date(newGroup.createdAt) : now;

        // normalize members array
        const existingMembers = Array.isArray(newGroup.members) ? newGroup.members : [];

        // ensure ownerEmail is also a member (if provided)
        if (newGroup.ownerEmail && typeof newGroup.ownerEmail === 'string') {
          const membersSet = new Set(existingMembers);
          membersSet.add(newGroup.ownerEmail);
          newGroup.members = Array.from(membersSet);
        } else {
          newGroup.members = existingMembers;
        }

        // membersCount
        newGroup.membersCount = Number(newGroup.members?.length || 0);

        // optional fields normalization
        if (newGroup.maxMembers) newGroup.maxMembers = Number(newGroup.maxMembers);

        const result = await groupsCollection.insertOne(newGroup);
        res.send({ insertedId: result.insertedId });
      } catch (err) {
        console.error('POST /groups error:', err);
        res.status(500).send({ error: 'Failed to create group' });
      }
    });

    // PATCH /groups/:id/join  -> add member (no duplicates)
    app.patch('/groups/:id/join', async (req, res) => {
      try {
        const { id } = req.params;
        const { memberEmail } = req.body || {};

        if (!ObjectId.isValid(id)) {
          return res.status(400).send({ error: 'Invalid group id' });
        }
        if (!memberEmail || typeof memberEmail !== 'string') {
          return res.status(400).send({ error: 'memberEmail required' });
        }

        const filter = { _id: new ObjectId(id) };
        const group = await groupsCollection.findOne(filter);
        if (!group) {
          return res.status(404).send({ error: 'Group not found' });
        }

        // If already member, short-circuit
        if (Array.isArray(group.members) && group.members.includes(memberEmail)) {
          return res.send({ alreadyMember: true });
        }

        // Add member and increment count atomically
        const update = {
          $push: { members: memberEmail },
          $inc: { membersCount: 1 },
        };
        const result = await groupsCollection.updateOne(filter, update);

        res.send({
          ok: true,
          matchedCount: result.matchedCount,
          modifiedCount: result.modifiedCount,
        });
      } catch (err) {
        console.error('PATCH /groups/:id/join error:', err);
        res.status(500).send({ error: 'Failed to join group' });
      }
    });

    // --------------------------
    // USERS ROUTES
    // --------------------------

    app.get('/users', async (req, res) => {
      try {
        const result = await usersCollection.find().toArray();
        res.send(result);
      } catch (err) {
        console.error('GET /users error:', err);
        res.status(500).send({ error: 'Failed to fetch users' });
      }
    });

    app.post('/users', async (req, res) => {
      try {
        const userProfile = req.body;
        if (!userProfile || !userProfile.email) {
          return res.status(400).send({ error: 'User profile with email is required' });
        }
        const result = await usersCollection.insertOne(userProfile);
        res.send({ insertedId: result.insertedId });
      } catch (err) {
        console.error('POST /users error:', err);
        res.status(500).send({ error: 'Failed to create user' });
      }
    });

    // patch users (update last sign-in time)
    app.patch('/users', async (req, res) => {
      try {
        const { email, lastSignInTime } = req.body || {};
        if (!email) return res.status(400).send({ error: 'email required' });

        const filter = { email };
        const updatedDoc = { $set: { lastSignInTime } };

        const result = await usersCollection.updateOne(filter, updatedDoc, { upsert: false });
        res.send({ matchedCount: result.matchedCount, modifiedCount: result.modifiedCount });
      } catch (err) {
        console.error('PATCH /users error:', err);
        res.status(500).send({ error: 'Failed to update user' });
      }
    });

    app.delete('/users/:id', async (req, res) => {
      try {
        const id = req.params.id;
        if (!ObjectId.isValid(id)) return res.status(400).send({ error: 'Invalid user id' });

        const query = { _id: new ObjectId(id) };
        const result = await usersCollection.deleteOne(query);
        res.send({ deletedCount: result.deletedCount });
      } catch (err) {
        console.error('DELETE /users/:id error:', err);
        res.status(500).send({ error: 'Failed to delete user' });
      }
    });

    // ping DB
    await client.db('admin').command({ ping: 1 });
    console.log('✅ MongoDB Connected!');
  } finally {
    // keep connection open for server lifetime
  }
}

run().catch((err) => {
  console.error('Mongo connection failed:', err);
  process.exit(1);
});

// Root health
app.get('/', (req, res) => {
  res.send('Lets bring every hobby hunters together.');
});

// Start server
app.listen(port, () => {
  console.log(`HobbyHub is running on port ${port}`);
});

