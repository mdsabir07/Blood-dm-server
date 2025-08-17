const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const admin = require("firebase-admin");

dotenv.config();
const stripe = require('stripe')(process.env.PAYMENT_GATEWAY_KEY);

const app = express();
const port = process.env.PORT || 5000;

// middleware
app.use(cors());
app.use(express.json());


// Firebase serviceAccount 
const serviceAccount = require("./firebase-admin-key.json");
admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});


const uri = process.env.MONGO_DB_URI;
console.log(uri);

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});

async function run() {
    try {
        const db = client.db('BloodDonate');
        const usersCollection = db.collection('users');
        const donationsCollection = db.collection('donations');
        const fundsCollection = db.collection('funds');
        const blogsCollection = db.collection('blogs');

        // ✅ Import after collections defined
        const checkUserStatus = require('./middlewares/checkUserStatus');


        // Token Verification Middleware
        const verifyFBToken = async (req, res, next) => {
            const authHeader = req.headers.authorization;
            if (!authHeader) {
                return res.status(401).send({ message: 'unauthorized access' });
            }
            const token = authHeader.split(' ')[1];
            if (!token) {
                return res.status(401).send({ message: 'unauthorized access' });
            }

            try {
                const decoded = await admin.auth().verifyIdToken(token);
                req.decoded = decoded;
                next();
            } catch (error) {
                return res.status(403).send({ message: 'Forbidden access' });
            }
        };

        // Admin verification
        const verifyAdmin = async (req, res, next) => {
            const email = req.decoded.email;
            const user = await usersCollection.findOne({ email });

            if (!user || user.role !== 'admin') {
                return res.status(403).send({ message: 'Forbidden access' });
            }
            next();
        };

        app.get('/users', verifyFBToken, checkUserStatus(usersCollection), verifyAdmin, async (req, res) => {
            const users = await usersCollection.find().toArray();
            res.send(users);
        });

        app.get('/users/role', verifyFBToken, async (req, res) => {
            const email = req.query.email;

            // Optional security: ensure the requested email matches the one in token
            if (email !== req.decoded.email) {
                return res.status(403).send({ message: 'Forbidden: Email mismatch' });
            }

            try {
                const user = await usersCollection.findOne(
                    { email: email.toLowerCase().trim() },
                    { projection: { _id: 0, email: 1, role: 1 } }
                );

                if (!user) {
                    return res.status(404).send({ message: 'User not found' });
                }

                const role = user.role || 'donor';
                res.status(200).send({ email: user.email, role });
            } catch (error) {
                console.error('Error fetching role:', error);
                res.status(500).send({ message: 'Failed to fetch role' });
            }
        });

        app.get('/users/profile', verifyFBToken, async (req, res) => {
            const email = req.query.email;
            if (email !== req.decoded.email) {
                return res.status(403).send({ message: 'Forbidden' });
            }
            const user = await usersCollection.findOne({ email });
            if (!user) return res.status(404).send({ message: 'User not found' });
            res.send(user);
        });

        app.put('/users/profile', verifyFBToken, async (req, res) => {
            const email = req.query.email;
            const updated = req.body;

            if (email !== req.decoded.email) {
                return res.status(403).send({ message: 'Forbidden' });
            }

            const result = await usersCollection.updateOne(
                { email },
                {
                    $set: {
                        name: updated.name,
                        avatar: updated.avatar,
                        bloodGroup: updated.bloodGroup,
                        district: updated.district,
                        upazila: updated.upazila,
                        updatedAt: new Date(),
                    },
                }
            );
            res.send({ message: 'Profile updated', result });
        })



        app.post('/users', async (req, res) => {
            try {
                const { name, email, avatar, bloodGroup, district, upazila } = req.body;

                // Basic field validation
                if (!name || !email || !avatar || !bloodGroup || !district || !upazila) {
                    return res.status(400).send({ message: 'Missing required fields.' });
                }

                // Check for duplicate by email
                const existingUser = await usersCollection.findOne({ email });

                if (existingUser) {
                    return res.status(409).send({ message: 'User already exists.' });
                }

                const newUser = {
                    name,
                    email,
                    avatar,
                    bloodGroup,
                    district,
                    upazila,
                    role: 'donor',
                    status: 'active',
                    createdAt: new Date(),
                    lastLoginAt: null
                };
                const result = await usersCollection.insertOne(newUser);
                res.status(201).send({
                    message: 'User registered successfully.',
                    insertedId: result.insertedId
                });

            } catch (error) {
                console.error('Error registering user:', error);
                res.status(500).send({ message: 'Internal server error.' });
            }
        });

        app.patch('/users/:id', verifyFBToken, checkUserStatus(usersCollection), verifyAdmin, async (req, res) => {
            const { id } = req.params;
            const updateData = req.body;

            const result = await usersCollection.updateOne(
                { _id: new ObjectId(id) },
                { $set: updateData }
            );

            res.send(result);
        });

        // Donations api's
        app.get('/donation-requests/public', async (req, res) => {
            const status = req.query.status || 'pending';
            try {
                const requests = await donationsCollection
                    .find({ status })
                    .sort({ createdAt: -1 })
                    .toArray();

                res.send(requests);
            } catch (error) {
                console.error('Error fetching public donation requests:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        // ✅ Fix the collection name if incorrect
        app.get('/donation-requests/:id', async (req, res) => {
            const { id } = req.params;
            if (!ObjectId.isValid(id)) {
                return res.status(400).send({ message: 'Invalid request ID' });
            }

            const request = await donationsCollection.findOne({ _id: new ObjectId(id) }); // ✅ fix here
            if (!request) return res.status(404).send({ message: 'Not found' });

            res.send(request);
        });



        app.get('/donation-requests', verifyFBToken, checkUserStatus(usersCollection), async (req, res) => {
            const email = req.query.email;

            if (email !== req.decoded.email) {
                return res.status(403).send({ message: "Forbidden: Email mismatch" });
            }

            const limit = parseInt(req.query.limit) || 0;

            const requests = await donationsCollection
                .find({ requesterEmail: email })
                .sort({ createdAt: -1 })
                .limit(limit)
                .toArray();

            res.send(requests);
        });



        app.post('/donation-requests', verifyFBToken, checkUserStatus(usersCollection), async (req, res) => {
            const data = req.body;

            const newRequest = {
                ...data,
                status: 'pending',
                createdAt: new Date(),
                updatedAt: new Date()
            };

            const result = await donationsCollection.insertOne(newRequest);
            res.status(201).send({ insertedId: result.insertedId });
        });

        app.patch('/donation-requests/:id', verifyFBToken, checkUserStatus(usersCollection), verifyAdmin, async (req, res) => {
            const { id } = req.params;
            const { status } = req.body;

            try {
                const result = await donationsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { status, updatedAt: new Date() } }
                );

                res.send({ message: 'Donation request updated.', result });
            } catch (error) {
                console.error('Error updating donation request:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        app.delete('/donation-requests/:id', verifyFBToken, checkUserStatus(usersCollection), verifyAdmin, async (req, res) => {
            const { id } = req.params;

            try {
                const result = await donationsCollection.deleteOne({ _id: new ObjectId(id) });

                if (result.deletedCount === 0) {
                    return res.status(404).send({ message: 'Donation request not found.' });
                }

                res.send({ message: 'Donation request deleted.', result });
            } catch (error) {
                console.error('Error deleting donation request:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });


        // Admin api
        app.get('/admin/dashboard-stats', verifyFBToken, checkUserStatus(usersCollection), verifyAdmin, async (req, res) => {
            try {
                const totalUsers = await usersCollection.countDocuments(); // ✅ All users, not just donors

                const totalFundingAgg = await fundsCollection.aggregate([
                    { $group: { _id: null, total: { $sum: "$amount" } } }
                ]).toArray();
                const totalFunding = totalFundingAgg[0]?.total || 0;

                const totalRequests = await donationsCollection.countDocuments();

                res.send({
                    totalUsers,
                    totalFunding,
                    totalRequests,
                });
            } catch (err) {
                console.error("Error fetching dashboard stats:", err);
                res.status(500).send({ message: "Internal Server Error" });
            }
        });

        // 1. Daily Donation Requests (Last 7 Days)
        app.get('/admin/stats/daily-requests', async (req, res) => {
            try {
                const today = new Date();
                today.setUTCHours(0, 0, 0, 0); // Start of today in UTC

                const sevenDaysAgo = new Date(today);
                sevenDaysAgo.setUTCDate(today.getUTCDate() - 6); // Go back 6 days to include today for 7 days total

                const pipeline = [
                    {
                        $match: {
                            createdAt: { $gte: sevenDaysAgo, $lte: today } // Filter for last 7 days
                        }
                    },
                    {
                        $group: {
                            _id: {
                                $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } // Group by date string
                            },
                            requests: { $sum: 1 } // Count requests per day
                        }
                    },
                    {
                        $sort: { "_id": 1 } // Sort by date
                    }
                ];

                const dailyStats = await donationsCollection.aggregate(pipeline).toArray();

                // Fill in missing days with 0 requests for a continuous chart
                const formattedData = [];
                for (let i = 0; i < 7; i++) {
                    const date = new Date(sevenDaysAgo);
                    date.setUTCDate(sevenDaysAgo.getUTCDate() + i); // Use setUTCDate for consistency
                    const dateString = date.toISOString().slice(0, 10); // YYYY-MM-DD
                    const found = dailyStats.find(d => d._id === dateString);
                    formattedData.push({ name: dateString, requests: found ? found.requests : 0 }); // Use actual date string for name
                }
                res.send(formattedData);
            } catch (error) {
                console.error('Error fetching daily stats:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        // 2. Weekly Donation Requests (Last 4 Weeks)
        app.get('/admin/stats/weekly-requests', async (req, res) => {
            try {
                const today = new Date();
                const fourWeeksAgo = new Date(today);
                fourWeeksAgo.setUTCDate(today.getUTCDate() - 28); // Roughly 4 weeks ago
                fourWeeksAgo.setUTCHours(0, 0, 0, 0);

                const pipeline = [
                    {
                        $match: {
                            createdAt: { $gte: fourWeeksAgo, $lte: today }
                        }
                    },
                    {
                        $group: {
                            _id: {
                                year: { $isoWeekYear: "$createdAt" },
                                week: { $isoWeek: "$createdAt" }
                            },
                            requests: { $sum: 1 }
                        }
                    },
                    {
                        $sort: { "_id.year": 1, "_id.week": 1 }
                    }
                ];

                const weeklyStats = await donationsCollection.aggregate(pipeline).toArray();

                // Fill in missing weeks with 0 requests for a continuous chart
                const formattedData = [];
                for (let i = 0; i < 4; i++) {
                    const weekDate = new Date(fourWeeksAgo);
                    weekDate.setUTCDate(fourWeeksAgo.getUTCDate() + (i * 7)); // Move by 7 days for each week

                    // Calculate ISO week year and week number for the current weekDate
                    const year = weekDate.getUTCFullYear();
                    const startOfYear = new Date(Date.UTC(year, 0, 1));
                    const days = Math.floor((weekDate - startOfYear) / (24 * 60 * 60 * 1000));
                    const weekNumber = Math.ceil((days + startOfYear.getUTCDay() + 1) / 7);

                    const found = weeklyStats.find(d => d._id.year === year && d._id.week === weekNumber);
                    formattedData.push({ name: `Week ${weekNumber}`, requests: found ? found.requests : 0 });
                }

                res.send(formattedData);
            } catch (error) {
                console.error('Error fetching weekly stats:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        // 3. Monthly Donation Requests (Last 6 Months)
        app.get('/admin/stats/monthly-requests', async (req, res) => {
            try {
                const today = new Date();
                const sixMonthsAgo = new Date(today);
                sixMonthsAgo.setUTCMonth(today.getUTCMonth() - 5);
                sixMonthsAgo.setUTCDate(1);
                sixMonthsAgo.setUTCHours(0, 0, 0, 0);

                const pipeline = [
                    {
                        $match: {
                            createdAt: { $gte: sixMonthsAgo, $lte: today }
                        }
                    },
                    {
                        $group: {
                            _id: {
                                year: { $year: "$createdAt" },
                                month: { $month: "$createdAt" }
                            },
                            requests: { $sum: 1 }
                        }
                    },
                    {
                        $sort: { "_id.year": 1, "_id.month": 1 }
                    }
                ];

                const monthlyStats = await donationsCollection.aggregate(pipeline).toArray();

                // Format for recharts (e.g., { name: 'Jan', requests: 150 })
                const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
                const formattedData = [];
                for (let i = 0; i < 6; i++) {
                    const date = new Date(sixMonthsAgo);
                    date.setUTCMonth(sixMonthsAgo.getUTCMonth() + i);
                    const monthName = monthNames[date.getUTCMonth()];
                    const year = date.getUTCFullYear();

                    const found = monthlyStats.find(d => d._id.year === year && d._id.month === (date.getUTCMonth() + 1));
                    formattedData.push({ name: monthName, requests: found ? found.requests : 0 });
                }
                res.send(formattedData);
            } catch (error) {
                console.error('Error fetching monthly stats:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        app.get('/admin/donations', verifyFBToken, checkUserStatus(usersCollection), verifyAdmin, async (req, res) => {
            const limit = Math.max(parseInt(req.query.limit) || 20, 1);
            const page = Math.max(parseInt(req.query.page) || 1, 1);

            try {
                const total = await donationsCollection.countDocuments();
                const donations = await donationsCollection
                    .find()
                    .sort({ createdAt: -1 })
                    .skip((page - 1) * limit)
                    .limit(limit)
                    .toArray();

                res.send({ donations, total, page, limit });
            } catch (err) {
                console.error('Error fetching admin donations:', err);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        }
        );

        // Blogs api's
        // Public API: GET published blogs
        app.get('/public-blogs', async (req, res) => {
            const { page = 1, limit = 10, sort = 'desc', featured } = req.query;

            const query = { status: 'published' };
            if (req.query.featured === 'true') {
                query.featured = true;
            }

            const sortOrderValue = sort === 'asc' ? 1 : -1;
            
            try {
                const skip = (page - 1) * limit;

                const blogs = await blogsCollection
                    .find(query)
                    .sort({ createdAt: sortOrderValue, _id: sortOrderValue }) // stable sort
                    .skip(parseInt(skip))
                    .limit(parseInt(limit))
                    .toArray();

                const total = await blogsCollection.countDocuments(query);

                res.send({ blogs, total });
            } catch (error) {
                console.error('Error fetching public blogs:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });


        // Public API: GET a single published blog by ID
        app.get('/public-blogs/:id', async (req, res) => {
            const { id } = req.params;
            if (!ObjectId.isValid(id)) {
                return res.status(400).send({ message: 'Invalid blog ID' });
            }

            try {
                // Only fetch if status is 'published' for public access
                const blog = await blogsCollection.findOne({ _id: new ObjectId(id), status: 'published' });
                if (!blog) {
                    return res.status(404).send({ message: 'Blog not found or not published' });
                }
                res.send(blog);
            } catch (error) {
                console.error('Error fetching public blog:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        // GET blogs with optional status filter and pagination
        app.get('/blogs', verifyFBToken, checkUserStatus(usersCollection), async (req, res) => {
            const { page = 1, limit = 10, status } = req.query;
            const query = {};

            if (status && (status === 'draft' || status === 'published')) {
                query.status = status;
            }

            try {
                const skip = (page - 1) * limit;
                const blogs = await blogsCollection
                    .find(query)
                    .sort({ createdAt: -1 })
                    .skip(parseInt(skip))
                    .limit(parseInt(limit))
                    .toArray();

                const total = await blogsCollection.countDocuments(query);
                res.send({ blogs, total });
            } catch (error) {
                console.error('Error fetching blogs:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        app.get('/blogs/:id', verifyFBToken, checkUserStatus(usersCollection), async (req, res) => {
            const { id } = req.params;
            if (!ObjectId.isValid(id)) {
                return res.status(400).send({ message: 'Invalid blog ID' });
            }

            try {
                const blog = await blogsCollection.findOne({ _id: new ObjectId(id) });
                if (!blog) {
                    return res.status(404).send({ message: 'Blog not found' });
                }
                res.send(blog);
            } catch (error) {
                console.error('Error fetching blog:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        // POST create new blog (only authenticated users)
        app.post('/blogs', verifyFBToken, checkUserStatus(usersCollection), async (req, res) => {
            const { title, thumbnailUrl, content } = req.body;

            if (!title || !thumbnailUrl || !content) {
                return res.status(400).send({ message: 'All fields are required.' });
            }

            try {
                const newBlog = {
                    title,
                    thumbnailUrl,
                    content,
                    status: 'draft', // default draft
                    createdAt: new Date(),
                    updatedAt: new Date(),
                    authorId: req.userId, // assume your verifyFBToken adds userId to req
                };

                const result = await blogsCollection.insertOne(newBlog);
                res.status(201).send({ message: 'Blog created', blogId: result.insertedId });
            } catch (error) {
                console.error('Error creating blog:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        app.patch('/blogs/:id', verifyFBToken, checkUserStatus(usersCollection), async (req, res) => {
            const { id } = req.params;
            const { status, title, thumbnailUrl, content } = req.body;

            if (!ObjectId.isValid(id)) {
                return res.status(400).send({ message: 'Invalid blog id' });
            }

            try {
                const updateFields = {};

                // ✅ Allow anyone (admin or volunteer) to update these:
                if (title) updateFields.title = title;
                if (thumbnailUrl) updateFields.thumbnailUrl = thumbnailUrl;
                if (content) updateFields.content = content;

                // ✅ Only admin can update status
                if (status) {
                    const email = req.decoded?.email;
                    const user = await usersCollection.findOne({ email });

                    if (user?.role !== 'admin') {
                        return res.status(403).send({ message: 'Only admins can update blog status' });
                    }

                    if (status !== 'draft' && status !== 'published') {
                        return res.status(400).send({ message: 'Invalid status value' });
                    }

                    updateFields.status = status;
                }

                updateFields.updatedAt = new Date();

                const result = await blogsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: updateFields }
                );

                if (result.matchedCount === 0) {
                    return res.status(404).send({ message: 'Blog not found' });
                }

                res.send({ message: 'Blog updated' });
            } catch (error) {
                console.error('Error updating blog:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        }
        );

        // DELETE blog - only admin
        app.delete('/blogs/:id', verifyFBToken, checkUserStatus(usersCollection), verifyAdmin, async (req, res) => {
            const { id } = req.params;

            if (!ObjectId.isValid(id)) {
                return res.status(400).send({ message: 'Invalid blog id' });
            }

            try {
                const result = await blogsCollection.deleteOne({ _id: new ObjectId(id) });
                if (result.deletedCount === 0) {
                    return res.status(404).send({ message: 'Blog not found' });
                }
                res.send({ message: 'Blog deleted' });
            } catch (error) {
                console.error('Error deleting blog:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        // Public API: GET donors based on search criteria
        app.get('/donors/search', async (req, res) => {
            const { bloodGroup, district, upazila } = req.query;
            const query = { role: 'donor' };

            if (bloodGroup) {
                query.bloodGroup = bloodGroup;
            }
            if (district) {
                query.district = district;
            }
            if (upazila) {
                query.upazila = upazila;
            }

            try {
                const donors = await usersCollection.find(query).toArray();
                res.send(donors);
            } catch (error) {
                console.error('Error searching donors:', error);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });


        // 1. POST /funds - To record a new fund transaction after successful payment
        app.post('/funds', verifyFBToken, checkUserStatus(usersCollection), async (req, res) => {
            const fund = req.body;
            const email = req.decoded.email;
            const name = req.decoded.name || fund.donorName;

            console.log('Received fund record request. Fund data:', fund);

            if (!fund || typeof fund.amount !== 'number' || fund.amount <= 0) {
                return res.status(400).send({ message: 'Invalid fund data: amount is required and must be a positive number.' });
            }

            const fundData = {
                amount: fund.amount,
                donorEmail: email,
                donorName: name,
                donatedAt: new Date(),
            };

            try {
                const result = await fundsCollection.insertOne(fundData);
                console.log('Fund inserted:', result.insertedId);
                res.status(201).send({ insertedId: result.insertedId });
            } catch (err) {
                console.error('Failed to insert fund:', err);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });


        // 2. GET /funds - To fetch all funds with pagination and donor names for tabular display
        app.get('/funds', async (req, res) => {
            try {
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 10;
                const skip = (page - 1) * limit;
                const total = await fundsCollection.countDocuments({});

                // Aggregate pipeline to fetch funds, join with users collection for donor name,
                // and apply pagination/sorting.
                const funds = await fundsCollection.aggregate([
                    { $skip: skip },
                    { $limit: limit },
                    {
                        $lookup: {
                            from: 'users',
                            localField: 'donorEmail',
                            foreignField: 'email',
                            as: 'donorInfo'
                        }
                    },
                    {
                        $unwind: {
                            path: '$donorInfo',
                            preserveNullAndEmptyArrays: true
                        }
                    },
                    {
                        $project: {
                            _id: 1,
                            amount: 1,
                            donatedAt: 1,
                            donorEmail: '$donorEmail',
                            donorName: '$donorInfo.name'
                        }
                    },
                    {
                        $sort: { donatedAt: -1 }
                    }
                ]).toArray();

                console.log('Fetched funds:', funds.length, 'Total funds count:', total);
                res.send({ funds, total });
            } catch (err) {
                console.error('Error fetching paginated funds:', err);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });


        // 3. GET /funds/total - To get the total sum of all funds
        app.get('/funds/total', async (req, res) => {
            console.log('Received GET /funds/total request.');
            try {
                const result = await fundsCollection.aggregate([
                    {
                        $group: {
                            _id: null,
                            totalAmount: { $sum: '$amount' }
                        }
                    }
                ]).toArray();

                const totalFunding = result[0]?.totalAmount || 0;
                console.log('Calculated total funding:', totalFunding);
                res.send({ totalFunding });
            } catch (err) {
                console.error('Error calculating total funds:', err);
                res.status(500).send({ message: 'Internal Server Error' });
            }
        });

        app.post('/create-payment-intent', async (req, res) => {
            const { amount } = req.body;
            console.log('Received request for payment intent. Amount:', amount);

            if (!amount || amount < 50) {
                return res.status(400).json({ error: 'Invalid amount. Minimum amount is $0.50.' });
            }

            try {
                const paymentIntent = await stripe.paymentIntents.create({
                    amount: amount,
                    currency: 'usd',
                    payment_method_types: ['card']
                });
                console.log('Payment Intent created:', paymentIntent.client_secret);
                res.json({ clientSecret: paymentIntent.client_secret });
            } catch (error) {
                console.error('Error creating payment intent:', error.message);
                res.status(500).json({ error: error.message });
            }
        });





        // Send a ping to confirm a successful connection
        await client.db("admin").command({ ping: 1 });
        console.log("Pinged your deployment. You successfully connected to MongoDB!");
    } finally {
        // Ensures that the client will close when you finish/error
    }
}
run().catch(console.dir);



// Simple route
app.get('/', (req, res) => {
    res.send('Blood donation server is running!');
});

// Start the server
app.listen(port, () => {
    console.log(`Blood donation server is running on port ${port}`);
})