const mongoose = require("mongoose");

const SiteSchema = new mongoose.Schema({
    siteId: {
        type: String,
        unique: true,
        required: true, // slug
    },

    url: {
        type: String,
        required: true,
    },

    passwordHash: {
        type: String,
        required: true,
    },

    createdAt: {
        type: String,
    },
});

module.exports = mongoose.model("Site", SiteSchema);