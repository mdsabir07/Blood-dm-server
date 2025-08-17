const { MongoClient } = require("mongodb");

const checkUserStatus = (usersCollection) => {
    return async (req, res, next) => {
        const email = req.decoded?.email;
        if (!email) {
            return res.status(401).send({ message: "Unauthorized" });
        }

        try {
            const user = await usersCollection.findOne({ email });

            if (!user || user.status === "blocked") {
                return res.status(403).send({ message: "Access denied: User is blocked." });
            }
            next(); // ✅ User is valid, continue
        } catch (err) {
            console.error("Error in checkUserStatus middleware:", err);
            res.status(500).send({ message: "Internal Server Error" });
        }
    };
};

module.exports = checkUserStatus;