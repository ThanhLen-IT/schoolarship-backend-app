const db=require('../config/db');
exports.get=async(req,res)=>{
 const result=await db.query('SELECT deadline_reminders FROM notification_preferences WHERE user_id=$1',[req.user.id]);
 res.json({success:true,data:result.rows[0]||{deadline_reminders:false}});
};
exports.update=async(req,res)=>{
 if(typeof req.body?.deadline_reminders!=='boolean')return res.status(400).json({success:false,message:'deadline_reminders phải là true hoặc false.'});
 const result=await db.query(`INSERT INTO notification_preferences(user_id,deadline_reminders) VALUES($1,$2)
 ON CONFLICT(user_id) DO UPDATE SET deadline_reminders=EXCLUDED.deadline_reminders RETURNING deadline_reminders`,[req.user.id,req.body.deadline_reminders]);
 res.json({success:true,data:result.rows[0]});
};
